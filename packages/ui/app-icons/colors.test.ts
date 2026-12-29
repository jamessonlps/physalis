import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { oklchToHex, readThemeColors } from './colors.ts';

const TOKENS_CSS = readFileSync(resolve(import.meta.dirname, '../src/styles/tokens.css'), 'utf8');

describe('[ui:oklch-to-hex] oklchToHex converts like the browser does', () => {
  it('[ui:oklch-to-hex] gives white, black and the sRGB primaries', () => {
    expect(oklchToHex(1, 0, 0)).toBe('#ffffff');
    expect(oklchToHex(0, 0, 0)).toBe('#000000');
    expect(oklchToHex(0.62796, 0.25768, 29.2339)).toBe('#ff0000');
    expect(oklchToHex(0.86644, 0.29483, 142.4953)).toBe('#00ff00');
    expect(oklchToHex(0.45201, 0.31321, 264.052)).toBe('#0000ff');
  });

  it('[ui:oklch-to-hex] matches the colors Chromium paints for the tokens (canvas readback, 17/12/2026)', () => {
    expect(oklchToHex(0.988, 0.003, 95)).toBe('#fcfbf9');
    expect(oklchToHex(0.255, 0.025, 266)).toBe('#1d232f');
    expect(oklchToHex(0.47, 0.19, 264)).toBe('#204ec3');
    expect(oklchToHex(0.905, 0.008, 264)).toBe('#dde0e5');
    expect(oklchToHex(0.185, 0.012, 266)).toBe('#101318');
    expect(oklchToHex(0.74, 0.12, 264)).toBe('#84a9f7');
  });

  it('[ui:oklch-to-hex] clips a color outside the sRGB gamut', () => {
    expect(oklchToHex(0.9, 0.4, 140)).toMatch(/^#[0-9a-f]{6}$/);
    expect(oklchToHex(0.9, 0.4, 140).slice(1, 3)).toBe('00');
  });
});

describe('[ui:app-icons-tokens] readThemeColors reads the icon tokens of each theme from tokens.css', () => {
  it('[ui:app-icons-tokens] reads the real tokens.css of both themes', () => {
    const colors = readThemeColors(TOKENS_CSS);
    for (const theme of [colors.light, colors.dark]) {
      for (const color of Object.values(theme)) expect(color).toMatch(/^#[0-9a-f]{6}$/);
    }
    expect(colors.light.background).not.toBe(colors.dark.background);
    expect(colors.light['brand-fruit']).not.toBe(colors.light.background);
  });

  it('[ui:app-icons-tokens] takes the values of the block of each theme, not the first occurrence in the file', () => {
    const css = [
      ':root {',
      '  --background: oklch(1 0 0);',
      '  --brand-calyx: oklch(0 0 0);',
      '  --brand-fruit: oklch(0.62796 0.25768 29.2339);',
      '  --border: oklch(1 0 0);',
      '}',
      '',
      '.dark {',
      '  --background: oklch(0 0 0);',
      '  --brand-calyx: oklch(1 0 0);',
      '  --brand-fruit: oklch(0.45201 0.31321 264.052);',
      '  --border: oklch(0 0 0);',
      '}',
    ].join('\n');
    expect(readThemeColors(css)).toEqual({
      light: { background: '#ffffff', 'brand-calyx': '#000000', 'brand-fruit': '#ff0000', border: '#ffffff' },
      dark: { background: '#000000', 'brand-calyx': '#ffffff', 'brand-fruit': '#0000ff', border: '#000000' },
    });
  });

  it('[ui:app-icons-tokens] fails naming what is missing: the block, the token or an opaque oklch', () => {
    expect(() => readThemeColors('.dark {\n}\n')).toThrow('the :root block (light theme) is missing');
    expect(() => readThemeColors(':root {\n  --background: oklch(1 0 0);\n}\n')).toThrow('--brand-calyx of the light theme is missing');
    const translucent = ':root {\n  --background: oklch(1 0 0 / 0.5);\n}\n';
    expect(() => readThemeColors(translucent)).toThrow('--background of the light theme is missing or is not an opaque oklch(L C H)');
    const open = ':root {\n  --background: oklch(1 0 0);\n  --brand-calyx: oklch(0 0 0);\n  --brand-fruit: oklch(1 0 0);\n  --border: oklch(1 0 0);\n';
    expect(() => readThemeColors(open)).toThrow('the .dark block (dark theme) is missing');
  });
});
