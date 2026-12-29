import { crc32 } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import type { AppIconOutput } from './icons.ts';
import { pngSize, sourceHashOf, withSourceHash } from './png.ts';
import { pngSourceHash, syncAppIcons, type AppIconsIo } from './sync.ts';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function drawn(width: number, height = width): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IEND', Buffer.alloc(0))]);
}

const META = '<meta name="theme-color" content="#ffffff" data-light="#ffffff" data-dark="#000000" />';
const HTML = (meta: string) => `<!doctype html>\n<html>\n  <head>\n    ${meta}\n    <script src="/theme.js"></script>\n  </head>\n</html>\n`;

const OUTPUTS: AppIconOutput[] = [
  { kind: 'text', path: 'manifest.webmanifest', content: '{"name":"Physalis"}\n' },
  { kind: 'png', path: 'icons/icon-192.png', size: 192, svg: '<svg id="any"/>' },
  { kind: 'png', path: 'icons/icon-maskable-512.png', size: 512, svg: '<svg id="maskable"/>' },
];

function memoryIo(html = HTML('<meta name="theme-color" content="#000000" data-light="#000000" data-dark="#000000" />')) {
  const files = new Map<string, Uint8Array>();
  const state = { html, drawings: 0, writes: 0, drawnSize: (size: number) => size };
  const io: AppIconsIo = {
    readPublic: (path) => Promise.resolve(files.get(path) ?? null),
    writePublic: (path, data) => {
      state.writes += 1;
      files.set(path, typeof data === 'string' ? Buffer.from(data, 'utf8') : data);
      return Promise.resolve();
    },
    readIndexHtml: () => Promise.resolve(state.html),
    writeIndexHtml: (value) => {
      state.html = value;
      return Promise.resolve();
    },
    rasterize: (_svg, size) => {
      state.drawings += 1;
      return Promise.resolve(drawn(state.drawnSize(size)));
    },
  };
  return { io, files, state };
}

describe('[ui:app-icons-check] generating writes the files and checking finds every drift', () => {
  it('[ui:app-icons-check] generates everything, with the source hash in each PNG, and then the check passes', async () => {
    const { io, files, state } = memoryIo();
    expect(await syncAppIcons(io, OUTPUTS, META, { check: false })).toEqual({ problems: [], count: 4 });
    expect(Buffer.from(files.get('manifest.webmanifest') ?? []).toString('utf8')).toBe('{"name":"Physalis"}\n');
    const icon = files.get('icons/icon-maskable-512.png') ?? Buffer.alloc(0);
    expect(pngSize(icon)).toEqual({ width: 512, height: 512 });
    expect(sourceHashOf(icon)).toBe(pngSourceHash({ size: 512, svg: '<svg id="maskable"/>' }));
    expect(state.html).toBe(HTML(META));
    expect(state.drawings).toBe(2);
    expect(await syncAppIcons(io, OUTPUTS, META, { check: true })).toEqual({ problems: [], count: 4 });
  });

  it('[ui:app-icons-check] does not draw nor write again what is up to date', async () => {
    const { io, state } = memoryIo();
    await syncAppIcons(io, OUTPUTS, META, { check: false });
    const before = { drawings: state.drawings, writes: state.writes };
    expect(await syncAppIcons(io, OUTPUTS, META, { check: false })).toEqual({ problems: [], count: 4 });
    expect({ drawings: state.drawings, writes: state.writes }).toEqual(before);
  });

  it('[ui:app-icons-check] the hash of a PNG changes with the drawing and with the size', () => {
    const base = pngSourceHash({ size: 192, svg: '<svg/>' });
    expect(pngSourceHash({ size: 512, svg: '<svg/>' })).not.toBe(base);
    expect(pngSourceHash({ size: 192, svg: '<svg id="other"/>' })).not.toBe(base);
    expect(base).toMatch(/^[0-9a-f]{64}$/);
  });

  it('[ui:app-icons-check] reports each drift without writing anything', async () => {
    const { io, files, state } = memoryIo(HTML('<meta name="theme-color" content="#123456" />'));
    files.set('manifest.webmanifest', Buffer.from('{"name":"Another"}\n'));
    files.set('icons/icon-192.png', withSourceHash(drawn(192), 'older'));
    const result = await syncAppIcons(io, [...OUTPUTS, { kind: 'text', path: 'favicon.svg', content: '<svg/>' }], META, { check: true });
    expect(result.problems).toEqual([
      'manifest.webmanifest: differs from the generated one',
      'icons/icon-192.png: drawn from an older source',
      'icons/icon-maskable-512.png: missing',
      'favicon.svg: missing',
      'index.html: the theme-color meta differs from the generated one',
    ]);
    expect(result.count).toBe(5);
    expect({ drawings: state.drawings, writes: state.writes }).toEqual({ drawings: 0, writes: 0 });
    expect(state.html).toBe(HTML('<meta name="theme-color" content="#123456" />'));
  });

  it('[ui:app-icons-check] reports a PNG of the wrong size, one without the hash and one that does not read', async () => {
    const output = OUTPUTS[1];
    if (output?.kind !== 'png') throw new Error('the second output is a PNG');
    const check = async (bytes: Uint8Array) => {
      const { io, files } = memoryIo(HTML(META));
      files.set(output.path, bytes);
      return (await syncAppIcons(io, [output], META, { check: true })).problems;
    };
    expect(await check(withSourceHash(drawn(180), pngSourceHash(output)))).toEqual(['icons/icon-192.png: 180x180, expected 192x192']);
    expect(await check(withSourceHash(drawn(192, 180), pngSourceHash(output)))).toEqual(['icons/icon-192.png: 192x180, expected 192x192']);
    expect(await check(drawn(192))).toEqual(['icons/icon-192.png: without the source hash']);
    expect(await check(Buffer.from('not a png'))).toEqual(['icons/icon-192.png: unreadable PNG (Error: not a PNG file)']);
  });

  it('[ui:app-icons-check] fixes a stale PNG when generating, drawing only that one', async () => {
    const { io, files, state } = memoryIo(HTML(META));
    await syncAppIcons(io, OUTPUTS, META, { check: false });
    files.set('icons/icon-192.png', withSourceHash(drawn(192), 'older'));
    const drawingsBefore = state.drawings;
    expect((await syncAppIcons(io, OUTPUTS, META, { check: false })).problems).toEqual([]);
    expect(state.drawings).toBe(drawingsBefore + 1);
    expect(sourceHashOf(files.get('icons/icon-192.png') ?? Buffer.alloc(0))).toBe(pngSourceHash({ size: 192, svg: '<svg id="any"/>' }));
  });

  it('[ui:app-icons-check] refuses a drawing that came out in another size', async () => {
    const { io, state } = memoryIo(HTML(META));
    state.drawnSize = (size) => size * 2;
    await expect(syncAppIcons(io, OUTPUTS, META, { check: false })).rejects.toThrow('icons/icon-192.png: the drawing came out 384x384, expected 192x192');
  });

  it('[ui:app-icons-check] asks for the theme-color meta in index.html, also when generating', async () => {
    const withoutMeta = HTML('<link rel="manifest" href="/manifest.webmanifest" />');
    for (const check of [true, false]) {
      const { io, state } = memoryIo(withoutMeta);
      const result = await syncAppIcons(io, [], META, { check });
      expect(result.problems).toEqual(['index.html: without the <meta name="theme-color"> (it goes before /theme.js)']);
      expect(state.html).toBe(withoutMeta);
    }
  });
});
