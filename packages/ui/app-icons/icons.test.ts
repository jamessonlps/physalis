import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { BRAND_MARK_BERRY, BRAND_MARK_BOUNDS, BRAND_MARK_CALYX } from '#lib/brand-mark';

import { readThemeColors } from './colors.ts';
import {
  appIconOutputs,
  appManifest,
  brandMarkBounds,
  ICON_CANVAS,
  iconPalette,
  iconSvg,
  MANIFEST_PATH,
  MASKABLE_SAFE_ZONE,
  markSide,
  themeColorMeta,
  type PngOutput,
} from './icons.ts';

const COLORS = readThemeColors(readFileSync(resolve(import.meta.dirname, '../src/styles/tokens.css'), 'utf8'));
const PALETTE = iconPalette(COLORS);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

describe('[ui:app-icons-svg] the icon is the mark of the interface, in the colors of the tokens', () => {
  it('[ui:app-icons-svg] uses the "Notebook" of the light theme: paper, calyx, golden fruit and the edge', () => {
    expect(PALETTE).toEqual({
      paper: COLORS.light.background,
      calyx: COLORS.light['brand-calyx'],
      fruit: COLORS.light['brand-fruit'],
      edge: COLORS.light.border,
    });
  });

  it('[ui:app-icons-svg] draws the berry and calyx of lib/brand-mark.ts, each in its color', () => {
    const svg = iconSvg('maskable', PALETTE);
    expect(svg).toContain(`<circle cx="${String(BRAND_MARK_BERRY.cx)}" cy="${String(BRAND_MARK_BERRY.cy)}" r="${String(BRAND_MARK_BERRY.r)}" fill="${PALETTE.fruit}"/>`);
    expect(svg).toContain(`<path d="${BRAND_MARK_CALYX}" fill="${PALETTE.calyx}"/>`);
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">')).toBe(true);
  });

  it('[ui:app-icons-svg] paints the mark from 0.7 to 19.3 on its grid, centered on the canvas', () => {
    expect(brandMarkBounds()).toEqual({ min: BRAND_MARK_BOUNDS.min, max: BRAND_MARK_BOUNDS.max });
    const scale = markSide('maskable') / (BRAND_MARK_BOUNDS.max - BRAND_MARK_BOUNDS.min);
    const offset = 512 - ((BRAND_MARK_BOUNDS.min + BRAND_MARK_BOUNDS.max) / 2) * scale;
    expect(iconSvg('maskable', PALETTE)).toContain(`<g transform="translate(${String(Number(offset.toFixed(4)))} ${String(Number(offset.toFixed(4)))}) scale(${String(Number(scale.toFixed(4)))})">`);
  });

  it('[ui:app-icons-svg] keeps the whole mark inside the safe zone of the maskable icon, with the background to the edges', () => {
    expect(markSide('maskable') * Math.SQRT2).toBeLessThanOrEqual(ICON_CANVAS * MASKABLE_SAFE_ZONE);
    expect(iconSvg('maskable', PALETTE)).toContain(`<rect width="1024" height="1024" fill="${PALETTE.paper}"/>`);
  });

  it('[ui:app-icons-svg] gives the "any" icon and the favicon a rounded tile with an edge, and the favicon a larger mark', () => {
    expect(iconSvg('any', PALETTE)).toContain(`<rect x="48" y="48" width="928" height="928" rx="207.5936" fill="${PALETTE.paper}" stroke="${PALETTE.edge}" stroke-width="6"/>`);
    expect(iconSvg('favicon', PALETTE)).toContain(`<rect x="16" y="16" width="992" height="992" rx="221.9104" fill="${PALETTE.paper}" stroke="${PALETTE.edge}" stroke-width="32"/>`);
    expect(markSide('favicon')).toBeGreaterThan(markSide('any'));
  });
});

describe('[ui:app-icons-manifest] the manifest has what the browsers need to install the app', () => {
  const manifest = appManifest(COLORS);
  const icons = records(manifest['icons']);

  it('[ui:app-icons-manifest] names the app, starts inside the scope and opens in its own window', () => {
    expect(manifest).toMatchObject({ id: '/', name: 'Physalis', short_name: 'Physalis', lang: 'en', start_url: '/', scope: '/', display: 'standalone' });
    expect(manifest['prefer_related_applications']).toBeUndefined();
    expect(manifest['theme_color']).toBe(COLORS.light.background);
    expect(manifest['background_color']).toBe(COLORS.light.background);
  });

  it('[ui:app-icons-manifest] has the "any" icons of 192 and 512 px and maskable ones of 512 and 1024 px, all PNG', () => {
    const of = (purpose: string) => icons.filter((icon) => icon['purpose'] === purpose).map((icon) => icon['sizes']);
    expect(of('any')).toEqual(['192x192', '512x512']);
    expect(of('maskable')).toEqual(['512x512', '1024x1024']);
    expect(icons.every((icon) => icon['type'] === 'image/png')).toBe(true);
  });

  it('[ui:app-icons-manifest] points each icon at a PNG the generator draws in that size', () => {
    const pngs = appIconOutputs(COLORS).filter((output): output is PngOutput => output.kind === 'png');
    for (const icon of icons) {
      const drawn = pngs.find((output) => `/${output.path}` === icon['src']);
      expect(drawn).toBeDefined();
      expect(`${String(drawn?.size)}x${String(drawn?.size)}`).toBe(icon['sizes']);
      expect(drawn?.svg).toBe(iconSvg(icon['purpose'] === 'maskable' ? 'maskable' : 'any', PALETTE));
    }
  });

  it('[ui:app-icons-manifest] has two shortcuts, both inside the scope', () => {
    const shortcuts = records(manifest['shortcuts']);
    expect(shortcuts.map((shortcut) => [shortcut['name'], shortcut['url']])).toEqual([
      ['New conversation', '/?chat=new'],
      ['Notifications', '/notifications'],
    ]);
  });

  it('[ui:app-icons-manifest] writes the manifest, the favicon and every PNG once, and the meta with the color of each theme', () => {
    const outputs = appIconOutputs(COLORS);
    expect(new Set(outputs.map((output) => output.path)).size).toBe(outputs.length);
    const manifestFile = outputs.find((output) => output.path === MANIFEST_PATH);
    expect(manifestFile?.kind === 'text' ? JSON.parse(manifestFile.content) : null).toEqual(manifest);
    expect(outputs.find((output) => output.path === 'favicon.svg')).toEqual({ kind: 'text', path: 'favicon.svg', content: iconSvg('favicon', PALETTE) });
    expect(outputs.find((output) => output.path === 'apple-touch-icon.png')).toEqual({ kind: 'png', path: 'apple-touch-icon.png', size: 180, svg: iconSvg('maskable', PALETTE) });
    expect(themeColorMeta(COLORS)).toBe(
      `<meta name="theme-color" content="${COLORS.light.background}" data-light="${COLORS.light.background}" data-dark="${COLORS.dark.background}" />`,
    );
  });
});
