import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHUNK_BYTES, sha256Range } from './chunks.ts';
import {
  completeMultipartBody,
  completeMultipartFailure,
  DEFAULT_MULTIPART_PART_BYTES,
  DEFAULT_MULTIPART_THRESHOLD_BYTES,
  MAX_PART_BYTES,
  MAX_PARTS,
  MIN_PART_BYTES,
  parseUploadId,
  planParts,
  resolveMultipartOptions,
  usesMultipart,
} from './s3-multipart.ts';

const MIB = 1024 * 1024;

describe('multipart plan', () => {
  it('[backup:s3-multipart-plan] the defaults and the threshold edge: only a file larger than the threshold goes in parts', () => {
    expect(resolveMultipartOptions({})).toEqual({ thresholdBytes: 256 * MIB, partBytes: 64 * MIB });
    expect(DEFAULT_MULTIPART_THRESHOLD_BYTES).toBe(256 * MIB);
    expect(DEFAULT_MULTIPART_PART_BYTES).toBe(64 * MIB);
    const { thresholdBytes } = resolveMultipartOptions({});
    expect(usesMultipart(thresholdBytes - 1, thresholdBytes)).toBe(false);
    expect(usesMultipart(thresholdBytes, thresholdBytes)).toBe(false);
    expect(usesMultipart(thresholdBytes + 1, thresholdBytes)).toBe(true);
  });

  it('[backup:s3-multipart-plan] the parts cover the file without gaps or leftovers, and the last one takes the rest', () => {
    const exact = planParts(10 * MIB, 5 * MIB);
    expect(exact.parts).toEqual([
      { number: 1, start: 0, end: 5 * MIB - 1 },
      { number: 2, start: 5 * MIB, end: 10 * MIB - 1 },
    ]);

    const withRest = planParts(11 * MIB, 5 * MIB);
    expect(withRest.partBytes).toBe(5 * MIB);
    expect(withRest.parts).toEqual([
      { number: 1, start: 0, end: 5 * MIB - 1 },
      { number: 2, start: 5 * MIB, end: 10 * MIB - 1 },
      { number: 3, start: 10 * MIB, end: 11 * MIB - 1 },
    ]);

    const oneByte = planParts(5 * MIB + 1, 5 * MIB);
    expect(oneByte.parts.at(-1)).toEqual({ number: 2, start: 5 * MIB, end: 5 * MIB });
    expect(planParts(1, 5 * MIB).parts).toEqual([{ number: 1, start: 0, end: 0 }]);
    expect(planParts(0, 5 * MIB).parts).toEqual([]);
  });

  it('[backup:s3-multipart-plan] more than 10,000 parts raises the part size to the smallest that fits', () => {
    const exactlyAtLimit = planParts(MAX_PARTS * MIN_PART_BYTES, MIN_PART_BYTES);
    expect(exactlyAtLimit.parts).toHaveLength(MAX_PARTS);
    expect(exactlyAtLimit.partBytes).toBe(MIN_PART_BYTES);

    const size = MAX_PARTS * MIN_PART_BYTES + 1;
    const raised = planParts(size, MIN_PART_BYTES);
    expect(raised.parts.length).toBeLessThanOrEqual(MAX_PARTS);
    expect(raised.partBytes).toBe(Math.ceil(size / MAX_PARTS));
    expect(raised.partBytes).toBeGreaterThan(MIN_PART_BYTES);
    expect(raised.parts.at(-1)?.end).toBe(size - 1);
    for (const [index, part] of raised.parts.entries()) expect(part.start).toBe(index === 0 ? 0 : (raised.parts[index - 1]?.end ?? -1) + 1);
  });

  it('[backup:s3-multipart-plan] an invalid size and one too large for 10,000 parts of 5 GiB are refused', () => {
    for (const size of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) expect(() => planParts(size, MIN_PART_BYTES), String(size)).toThrow(RangeError);
    expect(() => planParts(MAX_PARTS * MAX_PART_BYTES + 1, MAX_PART_BYTES)).toThrow(RangeError);
  });

  it('[backup:s3-multipart-plan] the options: the part between 5 MiB and 5 GiB and the threshold greater than or equal to the part; the error names only the field', () => {
    expect(resolveMultipartOptions({ multipartPartBytes: 5 * MIB, multipartThresholdBytes: 5 * MIB })).toEqual({ thresholdBytes: 5 * MIB, partBytes: 5 * MIB });
    expect(resolveMultipartOptions({ multipartPartBytes: MAX_PART_BYTES, multipartThresholdBytes: MAX_PART_BYTES })).toEqual({
      thresholdBytes: MAX_PART_BYTES,
      partBytes: MAX_PART_BYTES,
    });
    expect(resolveMultipartOptions({ multipartPartBytes: 1024 * MIB })).toEqual({ thresholdBytes: 1024 * MIB, partBytes: 1024 * MIB });

    for (const multipartPartBytes of [5 * MIB - 1, MAX_PART_BYTES + 1, 0, -5 * MIB, 5 * MIB + 0.5, Number.NaN]) {
      expect(() => resolveMultipartOptions({ multipartPartBytes }), String(multipartPartBytes)).toThrow(/multipartPartBytes/);
    }
    for (const multipartThresholdBytes of [5 * MIB - 1, 0, -1, 6 * MIB + 0.5, Number.NaN]) {
      expect(() => resolveMultipartOptions({ multipartPartBytes: 5 * MIB, multipartThresholdBytes }), String(multipartThresholdBytes)).toThrow(/multipartThresholdBytes/);
    }
    const error = (() => {
      try {
        resolveMultipartOptions({ multipartPartBytes: 123 });
      } catch (caught: unknown) {
        return caught;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(RangeError);
    expect(String(error)).not.toContain('123');
  });
});

describe('multipart XML', () => {
  it('[backup:s3-multipart-xml] reads the UploadId from the initiate response, with entities, and refuses anything that is not that response', () => {
    const body = (id: string) =>
      `<?xml version="1.0" encoding="UTF-8"?><InitiateMultipartUploadResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Bucket>b</Bucket><Key>k</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`;
    expect(parseUploadId(body('2~abc-123_XYZ'))).toBe('2~abc-123_XYZ');
    expect(parseUploadId(body('a&amp;b'))).toBe('a&b');
    expect(parseUploadId(body(''))).toBeUndefined();
    expect(parseUploadId('<InitiateMultipartUploadResult><UploadId>unclosed')).toBeUndefined();
    expect(parseUploadId('<Another><UploadId>x</UploadId></Another>')).toBeUndefined();
    expect(parseUploadId('<InitiateMultipartUploadResult></InitiateMultipartUploadResult>')).toBeUndefined();
    expect(parseUploadId('')).toBeUndefined();
  });

  it('[backup:s3-multipart-xml] the Complete body lists the parts in part-number order, with the ETag escaped', () => {
    expect(completeMultipartBody([{ number: 1, etag: '"a"' }])).toBe(
      '<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>&quot;a&quot;</ETag></Part></CompleteMultipartUpload>',
    );
    const body = completeMultipartBody([
      { number: 3, etag: '"c"' },
      { number: 1, etag: '"a&<>\'"' },
      { number: 2, etag: '"b"' },
    ]);
    expect(body.indexOf('<PartNumber>1<')).toBeLessThan(body.indexOf('<PartNumber>2<'));
    expect(body.indexOf('<PartNumber>2<')).toBeLessThan(body.indexOf('<PartNumber>3<'));
    expect(body).toContain('&quot;a&amp;&lt;&gt;&apos;&quot;');
  });

  it('[backup:s3-multipart-xml] a 200 with <Error> in the body becomes the S3 code; the normal result is success; the rest is unexpected_response', () => {
    const error = (code: string) => `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>x</Message></Error>`;
    expect(completeMultipartFailure(error('InternalError'))).toBe('unexpected_response');
    expect(completeMultipartFailure(error('NoSuchUpload'))).toBe('unexpected_response');
    expect(completeMultipartFailure(error('AccessDenied'))).toBe('access_denied');
    expect(completeMultipartFailure(error('NoSuchBucket'))).toBe('bucket_not_found');
    expect(completeMultipartFailure(error('RequestTimeout'))).toBe('timeout');
    expect(completeMultipartFailure(error('BadDigest'))).toBe('checksum_mismatch');
    expect(completeMultipartFailure('<Error></Error>')).toBe('unexpected_response');
    expect(
      completeMultipartFailure('<?xml version="1.0"?><CompleteMultipartUploadResult><Location>l</Location><ETag>"x-2"</ETag></CompleteMultipartUploadResult>'),
    ).toBeUndefined();
    expect(completeMultipartFailure('')).toBe('unexpected_response');
    expect(completeMultipartFailure('<html>proxy</html>')).toBe('unexpected_response');
  });
});

describe('sha256 of a part of the file', () => {
  it('[backup:s3-multipart-plan] the sha256 of each planned part is that of its bytes, including the one that crosses the read chunk and the one that goes past the end', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'physalis-backup-part-'));
    try {
      const bytes = randomBytes(2 * CHUNK_BYTES + 123);
      const path = join(dir, 'file');
      await writeFile(path, bytes);
      const sha = (from: number, to: number) => createHash('sha256').update(bytes.subarray(from, to + 1)).digest('hex');

      expect(await sha256Range(path, 0, bytes.length - 1)).toBe(sha(0, bytes.length - 1));
      expect(await sha256Range(path, CHUNK_BYTES - 10, CHUNK_BYTES + 10)).toBe(sha(CHUNK_BYTES - 10, CHUNK_BYTES + 10));
      expect(await sha256Range(path, 5, 5)).toBe(sha(5, 5));
      expect(await sha256Range(path, 100, bytes.length + 1000)).toBe(sha(100, bytes.length - 1));
      await expect(sha256Range(join(dir, 'does-not-exist'), 0, 1)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
