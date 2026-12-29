import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { guardObjectBody } from './verify.ts';

function source(next: () => Uint8Array | undefined): AsyncIterable<Uint8Array> {
  return {
    [Symbol.asyncIterator]: () => ({
      next: () => {
        try {
          const value = next();
          return Promise.resolve(value === undefined ? { done: true as const, value: undefined } : { done: false as const, value });
        } catch (error) {
          return Promise.reject(error instanceof Error ? error : new Error('failure'));
        }
      },
    }),
  };
}

function chunks(parts: readonly Uint8Array[]): AsyncIterable<Uint8Array> {
  const queue = [...parts];
  return source(() => queue.shift());
}

async function drain(source: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const out: Buffer[] = [];
  for await (const chunk of source) out.push(Buffer.from(chunk));
  return Buffer.concat(out);
}

const BODY = randomBytes(1000);
const EXPECTED = { sizeBytes: BODY.length, sha256: createHash('sha256').update(BODY).digest('hex') };
const PARTS = [BODY.subarray(0, 300), BODY.subarray(300, 301), BODY.subarray(301)];

describe('guard of the object body', () => {
  it('[ops:objects-body-guard] passes onward, unchanged, the body that checks out with the size and sha256 of the database', async () => {
    expect(await drain(guardObjectBody(chunks(PARTS), EXPECTED))).toEqual(BODY);
  });

  it('[ops:objects-body-guard] missing bytes throw checksum_mismatch at the end of the body', async () => {
    await expect(drain(guardObjectBody(chunks([BODY.subarray(0, 999)]), EXPECTED))).rejects.toMatchObject({ code: 'checksum_mismatch' });
    await expect(drain(guardObjectBody(chunks([]), EXPECTED))).rejects.toMatchObject({ code: 'checksum_mismatch' });
  });

  it('[ops:objects-body-guard] extra bytes throw checksum_mismatch without reading the rest', async () => {
    let pulled = 0;
    const endless = source(() => {
      pulled += 1;
      return Buffer.alloc(400);
    });

    await expect(drain(guardObjectBody(endless, EXPECTED))).rejects.toMatchObject({ code: 'checksum_mismatch' });
    expect(pulled).toBe(3);
  });

  it('[ops:objects-body-guard] the same size with other content throws checksum_mismatch', async () => {
    const changed = Buffer.from(BODY);
    changed[500] = (changed[500] ?? 0) ^ 1;

    await expect(drain(guardObjectBody(chunks([changed]), EXPECTED))).rejects.toMatchObject({ code: 'checksum_mismatch' });
  });

  it('[ops:objects-body-guard] a read failure of the body itself becomes objects_storage_unavailable, without the original message', async () => {
    let first = true;
    const broken = source(() => {
      if (first) {
        first = false;
        return BODY.subarray(0, 10);
      }
      throw new Error('connection to http://s3.internal:8333/secret dropped');
    });

    const error: unknown = await drain(guardObjectBody(broken, EXPECTED)).catch((caught: unknown) => caught);

    expect(error).toMatchObject({ code: 'objects_storage_unavailable' });
    expect(String(error)).not.toContain('s3.internal');
  });
});
