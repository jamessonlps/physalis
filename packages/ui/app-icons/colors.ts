export type ThemeName = 'light' | 'dark';

export const ICON_TOKENS = ['background', 'brand-calyx', 'brand-fruit', 'border'] as const;
export type IconToken = (typeof ICON_TOKENS)[number];

export type ThemeColors = Record<ThemeName, Record<IconToken, string>>;

const THEME_BLOCKS: Record<ThemeName, string> = { light: ':root', dark: '.dark' };

function linearToSrgb(value: number): number {
  return value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;
}

function toHexChannel(value: number): string {
  const byte = Math.round(Math.min(1, Math.max(0, value)) * 255);
  return byte.toString(16).padStart(2, '0');
}

export function oklchToHex(lightness: number, chroma: number, hue: number): string {
  const radians = (hue * Math.PI) / 180;
  const a = chroma * Math.cos(radians);
  const b = chroma * Math.sin(radians);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const red = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const green = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const blue = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  return `#${[red, green, blue].map((channel) => toHexChannel(linearToSrgb(channel))).join('')}`;
}

function blockOf(css: string, theme: ThemeName): string {
  const selector = THEME_BLOCKS[theme];
  const start = css.split('\n').findIndex((line) => line.trimEnd() === `${selector} {`);
  if (start === -1) throw new Error(`tokens.css: the ${selector} block (${theme} theme) is missing`);
  const lines = css.split('\n').slice(start + 1);
  const end = lines.findIndex((line) => line.trimEnd() === '}');
  return lines.slice(0, end === -1 ? lines.length : end).join('\n');
}

function tokenOf(block: string, theme: ThemeName, token: IconToken): string {
  const match = new RegExp(`^\\s*--${token}:\\s*oklch\\(([0-9.]+) ([0-9.]+) ([0-9.]+)\\);`, 'm').exec(block);
  if (match === null) throw new Error(`tokens.css: --${token} of the ${theme} theme is missing or is not an opaque oklch(L C H)`);
  const [, lightness = '', chroma = '', hue = ''] = match;
  return oklchToHex(Number(lightness), Number(chroma), Number(hue));
}

export function readThemeColors(css: string): ThemeColors {
  const read = (theme: ThemeName): Record<IconToken, string> => {
    const block = blockOf(css, theme);
    return {
      background: tokenOf(block, theme, 'background'),
      'brand-calyx': tokenOf(block, theme, 'brand-calyx'),
      'brand-fruit': tokenOf(block, theme, 'brand-fruit'),
      border: tokenOf(block, theme, 'border'),
    };
  };
  return { light: read('light'), dark: read('dark') };
}
