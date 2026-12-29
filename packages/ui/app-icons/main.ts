import { resolve } from 'node:path';

import { readThemeColors } from './colors.ts';
import { appIconOutputs, themeColorMeta } from './icons.ts';
import { createNodeIo } from './node-io.ts';
import { syncAppIcons } from './sync.ts';

const UI_DIR = resolve(import.meta.dirname, '..');
const WEB_DIR = resolve(UI_DIR, '../../apps/web');
const check = process.argv.includes('--check');
const { io, readTokens, closeBrowser } = createNodeIo({
  publicDir: resolve(WEB_DIR, 'public'),
  indexHtml: resolve(WEB_DIR, 'index.html'),
  tokensCss: resolve(UI_DIR, 'src/styles/tokens.css'),
  launchBrowser: async () => (await import('@playwright/test')).chromium.launch(),
});

try {
  const colors = readThemeColors(await readTokens());
  const { problems, count } = await syncAppIcons(io, appIconOutputs(colors), themeColorMeta(colors), { check });
  if (problems.length > 0) {
    console.error(`The installable app files do not match the mark and the tokens (run pnpm run app-icons:generate):\n${problems.join('\n')}`);
    process.exitCode = 1;
  } else {
    console.log(check ? `App icons checked (${String(count)} files).` : `App icons generated (${String(count)} files).`);
  }
} finally {
  await closeBrowser();
}
