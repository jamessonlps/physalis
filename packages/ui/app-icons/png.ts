import { crc32 } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const SOURCE_KEYWORD = 'physalis-source';

interface Chunk {
  type: string;
  start: number;
  end: number;
  data: Buffer;
}

function chunksOf(png: Uint8Array): Chunk[] {
  const file = Buffer.from(png);
  if (file.length < SIGNATURE.length || !file.subarray(0, SIGNATURE.length).equals(SIGNATURE)) throw new Error('not a PNG file');
  const chunks: Chunk[] = [];
  let offset = SIGNATURE.length;
  while (offset < file.length) {
    if (offset + 12 > file.length) throw new Error('truncated PNG chunk');
    const length = file.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > file.length) throw new Error('truncated PNG chunk');
    const type = file.toString('latin1', offset + 4, offset + 8);
    chunks.push({ type, start: offset, end, data: file.subarray(offset + 8, offset + 8 + length) });
    offset = end;
    if (type === 'IEND') break;
  }
  return chunks;
}

export function pngSize(png: Uint8Array): { width: number; height: number } {
  const [header] = chunksOf(png);
  if (header?.type !== 'IHDR' || header.data.length < 8) throw new Error('PNG without IHDR');
  return { width: header.data.readUInt32BE(0), height: header.data.readUInt32BE(4) };
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

export function sourceHashOf(png: Uint8Array): string | null {
  const prefix = `${SOURCE_KEYWORD}\0`;
  const text = chunksOf(png)
    .filter((item) => item.type === 'tEXt')
    .map((item) => item.data.toString('latin1'))
    .find((value) => value.startsWith(prefix));
  return text === undefined ? null : text.slice(prefix.length);
}

export function withSourceHash(png: Uint8Array, hash: string): Buffer {
  const file = Buffer.from(png);
  const chunks = chunksOf(file);
  const [header] = chunks;
  if (header?.type !== 'IHDR') throw new Error('PNG without IHDR');
  const prefix = `${SOURCE_KEYWORD}\0`;
  const kept = chunks.slice(1).filter((item) => !(item.type === 'tEXt' && item.data.toString('latin1').startsWith(prefix)));
  return Buffer.concat([
    file.subarray(0, header.end),
    chunk('tEXt', Buffer.from(`${prefix}${hash}`, 'latin1')),
    ...kept.map((item) => file.subarray(item.start, item.end)),
  ]);
}
