import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createNodeIo, type RasterBrowser, type RasterPage } from './node-io.ts';

let dir = '';

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'app-icons-node-io-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

interface PageRecord {
  viewport: { width: number; height: number };
  deviceScaleFactor: number;
  html: string;
  screenshot: { type: 'png'; omitBackground: boolean } | undefined;
  closed: boolean;
}

interface FakeBrowser {
  browser: RasterBrowser;
  state: { launches: number; closed: number; pages: PageRecord[]; failDrawing: boolean };
}

function fakeBrowser(): FakeBrowser & { launchBrowser: () => Promise<RasterBrowser> } {
  const state: FakeBrowser['state'] = { launches: 0, closed: 0, pages: [], failDrawing: false };
  const browser: RasterBrowser = {
    newPage: (options) => {
      const record: PageRecord = { ...options, html: '', screenshot: undefined, closed: false };
      state.pages.push(record);
      const page: RasterPage = {
        setContent: (html) => {
          record.html = html;
          return state.failDrawing ? Promise.reject(new Error('drawing failed')) : Promise.resolve();
        },
        screenshot: (screenshotOptions) => {
          record.screenshot = screenshotOptions;
          return Promise.resolve(PNG);
        },
        close: () => {
          record.closed = true;
          return Promise.resolve();
        },
      };
      return Promise.resolve(page);
    },
    close: () => {
      state.closed += 1;
      return Promise.resolve();
    },
  };
  return {
    browser,
    state,
    launchBrowser: () => {
      state.launches += 1;
      return Promise.resolve(browser);
    },
  };
}

function nodeIo(launchBrowser: () => Promise<RasterBrowser> = () => Promise.reject(new Error('no browser expected'))) {
  return createNodeIo({ publicDir: join(dir, 'public'), indexHtml: join(dir, 'index.html'), tokensCss: join(dir, 'tokens.css'), launchBrowser });
}

describe('[ui:app-icons-node-io] the disk behind the generator', () => {
  it('[ui:app-icons-node-io] reading a public file that does not exist gives null, and one that exists gives its bytes', async () => {
    const { io } = nodeIo();
    expect(await io.readPublic('manifest.webmanifest')).toBeNull();
    await mkdir(join(dir, 'public'), { recursive: true });
    await writeFile(join(dir, 'public', 'manifest.webmanifest'), '{"name":"Physalis"}\n');
    expect(Buffer.from((await io.readPublic('manifest.webmanifest')) ?? []).toString('utf8')).toBe('{"name":"Physalis"}\n');
  });

  it('[ui:app-icons-node-io] reading fails for any error other than a missing file', async () => {
    const { io } = nodeIo();
    await mkdir(join(dir, 'public', 'icons'), { recursive: true });
    await expect(io.readPublic('icons')).rejects.toMatchObject({ code: 'EISDIR' });
    await writeFile(join(dir, 'public', 'file'), 'x');
    await expect(io.readPublic('file/inside')).rejects.toMatchObject({ code: 'ENOTDIR' });
  });

  it('[ui:app-icons-node-io] writing creates the missing folders, writes text and bytes, and overwrites', async () => {
    const { io } = nodeIo();
    await io.writePublic('icons/nested/icon-192.png', PNG);
    await io.writePublic('manifest.webmanifest', '{"a":1}\n');
    expect(await readFile(join(dir, 'public', 'icons', 'nested', 'icon-192.png'))).toEqual(PNG);
    await io.writePublic('manifest.webmanifest', '{"a":2}\n');
    expect(await readFile(join(dir, 'public', 'manifest.webmanifest'), 'utf8')).toBe('{"a":2}\n');
  });

  it('[ui:app-icons-node-io] reads and writes the index.html and reads the tokens', async () => {
    const { io, readTokens } = nodeIo();
    await writeFile(join(dir, 'index.html'), '<html>old</html>\n');
    await writeFile(join(dir, 'tokens.css'), ':root{--a:#fff}\n');
    expect(await io.readIndexHtml()).toBe('<html>old</html>\n');
    await io.writeIndexHtml('<html>new</html>\n');
    expect(await readFile(join(dir, 'index.html'), 'utf8')).toBe('<html>new</html>\n');
    expect(await readTokens()).toBe(':root{--a:#fff}\n');
  });
});

describe('[ui:app-icons-node-io] the browser behind the drawing', () => {
  it('[ui:app-icons-node-io] opens the browser once for many drawings, one page per drawing with the size and a transparent background', async () => {
    const fake = fakeBrowser();
    const { io } = nodeIo(fake.launchBrowser);
    expect(fake.state.launches).toBe(0);
    expect(await io.rasterize('<svg id="a"/>', 192)).toEqual(PNG);
    await io.rasterize('<svg id="b"/>', 512);
    expect(fake.state.launches).toBe(1);
    expect(fake.state.pages.map((page) => page.viewport)).toEqual([
      { width: 192, height: 192 },
      { width: 512, height: 512 },
    ]);
    const [first, second] = fake.state.pages;
    expect(first?.deviceScaleFactor).toBe(1);
    expect(first?.screenshot).toEqual({ type: 'png', omitBackground: true });
    expect(first?.html).toBe(
      '<!doctype html><html><head><style>html,body{margin:0;background:transparent}svg{display:block;width:192px;height:192px}</style></head><body><svg id="a"/></body></html>',
    );
    expect(second?.html).toContain('width:512px;height:512px}</style></head><body><svg id="b"/></body>');
    expect(fake.state.pages.every((page) => page.closed)).toBe(true);
  });

  it('[ui:app-icons-node-io] closes the page also when the drawing fails, and the next drawing still works', async () => {
    const fake = fakeBrowser();
    const { io } = nodeIo(fake.launchBrowser);
    fake.state.failDrawing = true;
    await expect(io.rasterize('<svg/>', 192)).rejects.toThrow('drawing failed');
    expect(fake.state.pages.map((page) => page.closed)).toEqual([true]);
    fake.state.failDrawing = false;
    expect(await io.rasterize('<svg/>', 192)).toEqual(PNG);
    expect(fake.state.launches).toBe(1);
  });

  it('[ui:app-icons-node-io] closing the browser closes it once it was opened, and does nothing when no drawing opened it', async () => {
    const fake = fakeBrowser();
    const idle = nodeIo(fake.launchBrowser);
    await idle.closeBrowser();
    expect(fake.state.closed).toBe(0);
    await idle.io.rasterize('<svg/>', 192);
    await idle.closeBrowser();
    expect(fake.state.closed).toBe(1);
  });
});
