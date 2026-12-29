import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BackupError } from './errors.ts';
import {
  classifyS3Failure,
  decodeXmlText,
  describeThrown,
  expectSame,
  failureFromThrown,
  listQuery,
  objectsUnderPrefix,
  parseListObjectsV2,
  parseS3Config,
  parseS3ErrorCode,
  s3Url,
} from './s3-protocol.ts';

const CONFIG = {
  endpoint: 'https://s3.example.com',
  region: 'sa-east-1',
  bucket: 'my-backups',
  prefix: 'physalis/',
  forcePathStyle: true,
  accessKeyId: 'AKIAEXAMPLE',
  secretAccessKey: 'secret-that-never-shows',
};

function response(status: number, code?: string) {
  return { kind: 'response', status, code } as const;
}

function exception(name: string, code?: string) {
  return { kind: 'exception', name, code } as const;
}

describe('S3 error mapping', () => {
  it('[backup:s3-error-mapping] [backup:missing-object-s3-code] each status, S3 code and network error becomes the stable code', () => {
    const cases: [Parameters<typeof classifyS3Failure>[0], string][] = [
      [response(403, 'InvalidAccessKeyId'), 'invalid_credentials'],
      [response(403, 'SignatureDoesNotMatch'), 'invalid_credentials'],
      [response(400, 'InvalidToken'), 'invalid_credentials'],
      [response(400, 'ExpiredToken'), 'invalid_credentials'],
      [response(400, 'TokenRefreshRequired'), 'invalid_credentials'],
      [response(400, 'AuthorizationHeaderMalformed'), 'invalid_credentials'],
      [response(401), 'invalid_credentials'],
      [response(404, 'NoSuchBucket'), 'bucket_not_found'],
      [response(403, 'AccessDenied'), 'access_denied'],
      [response(403, 'AllAccessDisabled'), 'access_denied'],
      [response(403, 'AccountProblem'), 'access_denied'],
      [response(403), 'access_denied'],
      [response(403, 'CodeThatDoesNotExist'), 'access_denied'],
      [response(400, 'RequestTimeout'), 'timeout'],
      [response(408), 'timeout'],
      [response(504), 'timeout'],
      [response(400, 'BadDigest'), 'checksum_mismatch'],
      [response(400, 'XAmzContentSHA256Mismatch'), 'checksum_mismatch'],
      [response(404, 'NoSuchKey'), 'backup_not_found'],
      [response(404), 'unexpected_response'],
      [response(500, 'InternalError'), 'unexpected_response'],
      [response(503, 'SlowDown'), 'unexpected_response'],
      [response(301, 'PermanentRedirect'), 'unexpected_response'],
      [response(200, 'constructor'), 'unexpected_response'],
      [exception('TimeoutError'), 'timeout'],
      [exception('AbortError'), 'timeout'],
      [exception('TypeError', 'UND_ERR_CONNECT_TIMEOUT'), 'timeout'],
      [exception('TypeError', 'UND_ERR_HEADERS_TIMEOUT'), 'timeout'],
      [exception('TypeError', 'UND_ERR_BODY_TIMEOUT'), 'timeout'],
      [exception('Error', 'ETIMEDOUT'), 'timeout'],
      [exception('TypeError', 'ECONNREFUSED'), 'network_error'],
      [exception('TypeError', 'ENOTFOUND'), 'network_error'],
      [exception('TypeError', 'ECONNRESET'), 'network_error'],
      [exception('TypeError', 'UND_ERR_SOCKET'), 'network_error'],
      [exception('TypeError'), 'network_error'],
      [exception('unknown'), 'network_error'],
    ];
    for (const [failure, code] of cases) expect(classifyS3Failure(failure), JSON.stringify(failure)).toBe(code);
  });

  it('describes the exception by its name and the code of its cause, without the message', () => {
    const fetchFailed = new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:9'), { code: 'ECONNREFUSED' }) });
    expect(describeThrown(fetchFailed)).toEqual({ kind: 'exception', name: 'TypeError', code: 'ECONNREFUSED' });
    expect(describeThrown(Object.assign(new Error('x'), { code: 'ETIMEDOUT' }))).toEqual({ kind: 'exception', name: 'Error', code: 'ETIMEDOUT' });
    expect(describeThrown(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))).toEqual({
      kind: 'exception',
      name: 'TimeoutError',
      code: undefined,
    });
    expect(describeThrown(Object.assign(new Error('x'), { code: 42 }))).toEqual({ kind: 'exception', name: 'Error', code: undefined });
    expect(describeThrown('text')).toEqual({ kind: 'exception', name: 'unknown', code: undefined });
    expect(describeThrown(null)).toEqual({ kind: 'exception', name: 'unknown', code: undefined });
  });

  it('failureFromThrown keeps the backup error and replaces any other one with the code, without the original message', () => {
    const original = new BackupError('bucket_not_found');
    expect(failureFromThrown(original)).toBe(original);
    const replaced = failureFromThrown(new TypeError('fetch failed https://secret-key@host/'));
    expect(replaced).toMatchObject({ code: 'network_error' });
    expect(replaced.message).not.toContain('secret-key');
  });

  it('expectSame throws the given code when the values differ', () => {
    expect(() => {
      expectSame('10', '10', 'checksum_mismatch');
    }).not.toThrow();
    expect(() => {
      expectSame(null, '10', 'checksum_mismatch');
    }).toThrow(expect.objectContaining({ code: 'checksum_mismatch' }));
  });
});

describe('S3 configuration and URLs', () => {
  it('checks the configuration and refuses an invalid field without showing values', () => {
    expect(parseS3Config(CONFIG)).toEqual(CONFIG);
    expect(parseS3Config({ ...CONFIG, prefix: '' }).prefix).toBe('');
    const invalid = [
      { ...CONFIG, endpoint: 'ftp://s3.example.com' },
      { ...CONFIG, endpoint: 'https://s3.example.com/path' },
      { ...CONFIG, endpoint: 'https://s3.example.com/?x=1' },
      { ...CONFIG, endpoint: 'https://user:secret-that-never-shows@s3.example.com' },
      { ...CONFIG, bucket: 'Uppercase' },
      { ...CONFIG, prefix: 'no-slash' },
      { ...CONFIG, prefix: '/starts-with-slash/' },
      { ...CONFIG, region: '' },
      { ...CONFIG, accessKeyId: 'with space' },
      { ...CONFIG, secretAccessKey: '' },
    ];
    for (const config of invalid) {
      const error = (() => {
        try {
          parseS3Config(config);
        } catch (caught) {
          return caught;
        }
        return undefined;
      })();
      expect(error, JSON.stringify(config)).toBeInstanceOf(TypeError);
      expect(String(error)).not.toContain('secret-that-never-shows');
    }
    expect(() => parseS3Config({ ...CONFIG, bucket: 'X', region: '' })).toThrow('S3 configuration is invalid: region, bucket');
  });

  it('builds the URL in path style and in subdomain style', () => {
    expect(s3Url(CONFIG, 'physalis/file.phsbk')).toBe('https://s3.example.com/my-backups/physalis/file.phsbk');
    expect(s3Url(CONFIG, '', { 'list-type': '2', prefix: 'physalis/' })).toBe(
      'https://s3.example.com/my-backups?list-type=2&prefix=physalis%2F',
    );
    const virtual = { ...CONFIG, endpoint: 'http://s3.local:9000', forcePathStyle: false };
    expect(s3Url(virtual, 'a b/c')).toBe('http://my-backups.s3.local:9000/a%20b/c');
    expect(s3Url(virtual, '')).toBe('http://my-backups.s3.local:9000/');
  });

  it('builds the query of each ListObjectsV2 page', () => {
    expect(listQuery('p/', 1000, undefined)).toEqual({ 'list-type': '2', prefix: 'p/', 'max-keys': '1000' });
    expect(listQuery('', 2, 'token+/=')).toEqual({ 'list-type': '2', prefix: '', 'max-keys': '2', 'continuation-token': 'token+/=' });
  });
});

describe('S3 XML responses', () => {
  const page = (truncated: string, contents: string, token = '') =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>b</Name><IsTruncated>${truncated}</IsTruncated>${contents}${token}</ListBucketResult>`;
  const item = (key: string, size: string) => `<Contents><Key>${key}</Key><ETag>&#34;x&#34;</ETag><Size>${size}</Size></Contents>`;

  it('reads a page with objects and the token of the next one', () => {
    expect(parseListObjectsV2(page('true', item('p/a&amp;b.phsbk', '10') + item('p/c', '0'), '<NextContinuationToken>tok&#x2B;1</NextContinuationToken>'))).toEqual({
      objects: [
        { key: 'p/a&b.phsbk', sizeBytes: 10 },
        { key: 'p/c', sizeBytes: 0 },
      ],
      nextContinuationToken: 'tok+1',
    });
    expect(parseListObjectsV2(page('false', ''))).toEqual({ objects: [], nextContinuationToken: undefined });
  });

  it('anything that is not a ListObjectsV2 page returns undefined', () => {
    for (const xml of [
      '<html>this is not an S3</html>',
      '',
      page('maybe', ''),
      page('true', ''),
      page('true', '', '<NextContinuationToken></NextContinuationToken>'),
      page('false', '<Contents><Size>1</Size></Contents>'),
      page('false', '<Contents><Key>p/a</Key></Contents>'),
      page('false', item('p/a', 'ten')),
      page('false', item('p/a', '-1')),
      page('false', '<Contents><Key>p/a</Key>'),
      page('false', '<Contents><Key>p/a<Size>1</Size></Contents>'),
      '<ListBucketResult><IsTruncated>false',
    ]) {
      expect(parseListObjectsV2(xml), xml).toBeUndefined();
    }
  });

  it('reads the code of an error response', () => {
    expect(parseS3ErrorCode('<?xml version="1.0"?><Error><Code>NoSuchBucket</Code><Message>x</Message></Error>')).toBe('NoSuchBucket');
    expect(parseS3ErrorCode('<Error><Message>no code</Message></Error>')).toBeUndefined();
    expect(parseS3ErrorCode('')).toBeUndefined();
    expect(parseS3ErrorCode('<Error><Code>Open')).toBeUndefined();
  });

  it('undoes the XML entities', () => {
    expect(decodeXmlText('a&amp;b &lt;c&gt; &quot;d&quot; &apos;e&apos; &#34;f&#34; &#x41;')).toBe(`a&b <c> "d" 'e' "f" A`);
    expect(decodeXmlText('&unknown; &#x110000; &#9999999;')).toBe('&unknown; &#x110000; &#9999999;');
  });

  it('separates the objects just below the prefix', () => {
    const objects = [
      { key: 'p/a.phsbk', sizeBytes: 1 },
      { key: 'p/sub/b.phsbk', sizeBytes: 2 },
      { key: 'p/', sizeBytes: 0 },
      { key: 'other/c', sizeBytes: 3 },
    ];
    expect(objectsUnderPrefix(objects, 'p/')).toEqual([{ name: 'a.phsbk', sizeBytes: 1 }]);
    expect(objectsUnderPrefix(objects, '')).toEqual([]);
    expect(objectsUnderPrefix([{ key: 'root.phsbk', sizeBytes: 4 }], '')).toEqual([{ name: 'root.phsbk', sizeBytes: 4 }]);
  });
});

describe('package boundary', () => {
  it('[backup:package-boundary] the backup depends only on the contracts and on aws4fetch', () => {
    const pkg: unknown = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8'));
    expect(pkg).toEqual(expect.objectContaining({ dependencies: { '@physalis/contracts': 'workspace:*', aws4fetch: '1.0.20' } }));
    expect(pkg).not.toHaveProperty('devDependencies');
    expect(pkg).not.toHaveProperty('optionalDependencies');
  });
});
