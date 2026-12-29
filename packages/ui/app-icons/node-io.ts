import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import type { AppIconsIo } from './sync.ts';

export interface RasterPage {
  setContent(html: string): Promise<void>;
  screenshot(options: { type: 'png'; omitBackground: boolean }): Promise<Uint8Array>;
  close(): Promise<void>;
}

export interface RasterBrowser {
  newPage(options: { viewport: { width: number; height: number }; deviceScaleFactor: number }): Promise<RasterPage>;
  close(): Promise<void>;
}

export interface NodeIoOptions {
  publicDir: string;
  indexHtml: string;
  tokensCss: string;
  launchBrowser: () => Promise<RasterBrowser>;
}

export interface NodeIo {
  io: AppIconsIo;
  readTokens: () => Promise<string>;
  closeBrowser: () => Promise<void>;
}

export function createNodeIo(options: NodeIoOptions): NodeIo {
  let browser: RasterBrowser | undefined;

  const io: AppIconsIo = {
    async readPublic(path) {
      try {
        return await readFile(resolve(options.publicDir, path));
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
        throw error;
      }
    },
    async writePublic(path, data) {
      const file = resolve(options.publicDir, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, data);
    },
    readIndexHtml: () => readFile(options.indexHtml, 'utf8'),
    writeIndexHtml: (html) => writeFile(options.indexHtml, html),
    async rasterize(svg, size) {
      browser ??= await options.launchBrowser();
      const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
      try {
        const style = `html,body{margin:0;background:transparent}svg{display:block;width:${String(size)}px;height:${String(size)}px}`;
        await page.setContent(`<!doctype html><html><head><style>${style}</style></head><body>${svg}</body></html>`);
        return await page.screenshot({ type: 'png', omitBackground: true });
      } finally {
        await page.close();
      }
    },
  };

  return {
    io,
    readTokens: () => readFile(options.tokensCss, 'utf8'),
    closeBrowser: async () => {
      await browser?.close();
    },
  };
}
