import { crc32, deflateSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { pngSize, SOURCE_KEYWORD, sourceHashOf, withSourceHash } from './png.ts';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function ihdr(width: number, height: number): Buffer {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data.writeUInt8(8, 8);
  data.writeUInt8(6, 9);
  return chunk('IHDR', data);
}

function bluePng(width: number, height: number, ...extra: Buffer[]): Buffer {
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 4, Buffer.from([0x20, 0x4e, 0xc3, 0xff]))]);
  const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)));
  return Buffer.concat([SIGNATURE, ihdr(width, height), ...extra, chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))]);
}

function chunks(png: Buffer): { type: string; data: Buffer; crcOk: boolean }[] {
  const out: { type: string; data: Buffer; crcOk: boolean }[] = [];
  let offset = 8;
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('latin1', offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    const crcOk = png.readUInt32BE(offset + 8 + length) === crc32(png.subarray(offset + 4, offset + 8 + length));
    out.push({ type, data, crcOk });
    offset += 12 + length;
  }
  return out;
}

describe('[ui:app-icons-png-source] the source hash travels inside the PNG', () => {
  it('[ui:app-icons-png-source] reads the size from the IHDR', () => {
    expect(pngSize(bluePng(3, 2))).toEqual({ width: 3, height: 2 });
  });

  it('[ui:app-icons-png-source] writes the hash in a valid tEXt chunk right after the IHDR and reads it back, keeping the image', () => {
    const original = bluePng(4, 4);
    const marked = withSourceHash(original, 'abc123');
    expect(sourceHashOf(original)).toBeNull();
    expect(sourceHashOf(marked)).toBe('abc123');
    const list = chunks(marked);
    expect(list.map((item) => item.type)).toEqual(['IHDR', 'tEXt', 'IDAT', 'IEND']);
    expect(list.every((item) => item.crcOk)).toBe(true);
    expect(list[1]?.data.toString('latin1')).toBe(`${SOURCE_KEYWORD}\0abc123`);
    expect(list[2]?.data.equals(chunks(original)[1]?.data ?? Buffer.alloc(0))).toBe(true);
    expect(pngSize(marked)).toEqual({ width: 4, height: 4 });
  });

  it('[ui:app-icons-png-source] replaces an older hash and keeps the other text chunks', () => {
    const comment = chunk('tEXt', Buffer.from('Comment\0kept', 'latin1'));
    const marked = withSourceHash(withSourceHash(bluePng(1, 1, comment), 'old'), 'new');
    expect(sourceHashOf(marked)).toBe('new');
    const texts = chunks(marked).filter((item) => item.type === 'tEXt').map((item) => item.data.toString('latin1'));
    expect(texts).toEqual([`${SOURCE_KEYWORD}\0new`, 'Comment\0kept']);
  });

  it('[ui:app-icons-png-source] stops at the IEND and accepts a file without one', () => {
    const trailing = Buffer.concat([withSourceHash(bluePng(1, 1), 'h'), Buffer.from('garbage after the end')]);
    expect(sourceHashOf(trailing)).toBe('h');
    const withoutEnd = Buffer.concat([SIGNATURE, ihdr(5, 6)]);
    expect(pngSize(withoutEnd)).toEqual({ width: 5, height: 6 });
    expect(sourceHashOf(withoutEnd)).toBeNull();
  });

  it('[ui:app-icons-png-source] refuses what is not a whole PNG', () => {
    expect(() => pngSize(Buffer.from('not a png'))).toThrow('not a PNG file');
    expect(() => pngSize(Buffer.from([0x89, 0x50]))).toThrow('not a PNG file');
    expect(() => pngSize(Buffer.concat([SIGNATURE, Buffer.from([0, 0, 0])]))).toThrow('truncated PNG chunk');
    expect(() => pngSize(bluePng(1, 1).subarray(0, 20))).toThrow('truncated PNG chunk');
    const endOnly = Buffer.concat([SIGNATURE, chunk('IEND', Buffer.alloc(0))]);
    expect(() => pngSize(endOnly)).toThrow('PNG without IHDR');
    expect(() => pngSize(SIGNATURE)).toThrow('PNG without IHDR');
    expect(() => pngSize(Buffer.concat([SIGNATURE, chunk('IHDR', Buffer.alloc(4))]))).toThrow('PNG without IHDR');
    expect(() => withSourceHash(endOnly, 'h')).toThrow('PNG without IHDR');
    expect(() => withSourceHash(SIGNATURE, 'h')).toThrow('PNG without IHDR');
  });
});
