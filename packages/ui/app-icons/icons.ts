import {
  BRAND_MARK_BERRY,
  BRAND_MARK_BOUNDS,
  BRAND_MARK_CALYX,
} from '#lib/brand-mark';

import type { ThemeColors } from './colors.ts';

export const ICON_CANVAS = 1024;

export const MASKABLE_SAFE_ZONE = 0.8;

export interface IconPalette {
  paper: string;
  calyx: string;
  fruit: string;
  edge: string;
}

export function iconPalette(colors: ThemeColors): IconPalette {
  return { paper: colors.light.background, calyx: colors.light['brand-calyx'], fruit: colors.light['brand-fruit'], edge: colors.light.border };
}

export type IconShape = 'maskable' | 'any' | 'favicon';

interface IconLayout {
  inset: number | null;
  radius: number;
  mark: number;
  edge: number;
}

const LAYOUTS: Record<IconShape, IconLayout> = {
  maskable: { inset: null, radius: 0, mark: 0.5, edge: 0 },
  any: { inset: 48, radius: 0.2237, mark: 0.5, edge: 6 },
  favicon: { inset: 16, radius: 0.2237, mark: 0.64, edge: 32 },
};

function format(value: number): string {
  return String(Number(value.toFixed(4)));
}

export function brandMarkBounds(): { min: number; max: number } {
  return { min: BRAND_MARK_BOUNDS.min, max: BRAND_MARK_BOUNDS.max };
}

export function markSide(shape: IconShape): number {
  const layout = LAYOUTS[shape];
  return (ICON_CANVAS - 2 * (layout.inset ?? 0)) * layout.mark;
}

function roundedRect(x: number, y: number, size: number, radius: number, paint: string): string {
  return `<rect x="${format(x)}" y="${format(y)}" width="${format(size)}" height="${format(size)}" rx="${format(radius)}" ${paint}/>`;
}

export function iconSvg(shape: IconShape, palette: IconPalette): string {
  const layout = LAYOUTS[shape];
  const bounds = brandMarkBounds();
  const scale = markSide(shape) / (bounds.max - bounds.min);
  const offset = ICON_CANVAS / 2 - ((bounds.min + bounds.max) / 2) * scale;
  const background =
    layout.inset === null
      ? `<rect width="${format(ICON_CANVAS)}" height="${format(ICON_CANVAS)}" fill="${palette.paper}"/>`
      : roundedRect(
          layout.inset,
          layout.inset,
          ICON_CANVAS - 2 * layout.inset,
          (ICON_CANVAS - 2 * layout.inset) * layout.radius,
          `fill="${palette.paper}" stroke="${palette.edge}" stroke-width="${format(layout.edge)}"`,
        );
  const mark = [
    `<circle cx="${format(BRAND_MARK_BERRY.cx)}" cy="${format(BRAND_MARK_BERRY.cy)}" r="${format(BRAND_MARK_BERRY.r)}" fill="${palette.fruit}"/>`,
    `<path d="${BRAND_MARK_CALYX}" fill="${palette.calyx}"/>`,
  ];
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${format(ICON_CANVAS)} ${format(ICON_CANVAS)}">`,
    `  ${background}`,
    `  <g transform="translate(${format(offset)} ${format(offset)}) scale(${format(scale)})">`,
    ...mark.map((element) => `    ${element}`),
    '  </g>',
    '</svg>',
    '',
  ].join('\n');
}

export interface TextOutput {
  kind: 'text';
  path: string;
  content: string;
}

export interface PngOutput {
  kind: 'png';
  path: string;
  size: number;
  svg: string;
}

export type AppIconOutput = TextOutput | PngOutput;

export const ICON_PATHS = {
  favicon: 'favicon.svg',
  favicon32: 'icons/favicon-32.png',
  appleTouch: 'apple-touch-icon.png',
  any192: 'icons/icon-192.png',
  any512: 'icons/icon-512.png',
  maskable512: 'icons/icon-maskable-512.png',
  maskable1024: 'icons/icon-maskable-1024.png',
} as const;

export const MANIFEST_PATH = 'manifest.webmanifest';

export function appManifest(colors: ThemeColors): Record<string, unknown> {
  const png = (path: string, size: number, purpose: 'any' | 'maskable') => ({
    src: `/${path}`,
    sizes: `${String(size)}x${String(size)}`,
    type: 'image/png',
    purpose,
  });
  return {
    id: '/',
    name: 'Physalis',
    short_name: 'Physalis',
    description: 'Personal workspace for tasks, docs, and AI chat.',
    lang: 'en',
    dir: 'ltr',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: colors.light.background,
    theme_color: colors.light.background,
    categories: ['productivity'],
    icons: [
      png(ICON_PATHS.any192, 192, 'any'),
      png(ICON_PATHS.any512, 512, 'any'),
      png(ICON_PATHS.maskable512, 512, 'maskable'),
      png(ICON_PATHS.maskable1024, 1024, 'maskable'),
    ],
    shortcuts: [
      { name: 'New conversation', short_name: 'Chat', description: 'Opens the AI chat in a new conversation.', url: '/?chat=new' },
      { name: 'Notifications', description: 'Opens notifications.', url: '/notifications' },
    ],
  };
}

export function themeColorMeta(colors: ThemeColors): string {
  const { light, dark } = colors;
  return `<meta name="theme-color" content="${light.background}" data-light="${light.background}" data-dark="${dark.background}" />`;
}

export function appIconOutputs(colors: ThemeColors): AppIconOutput[] {
  const palette = iconPalette(colors);
  const maskable = iconSvg('maskable', palette);
  const any = iconSvg('any', palette);
  const favicon = iconSvg('favicon', palette);
  return [
    { kind: 'text', path: MANIFEST_PATH, content: `${JSON.stringify(appManifest(colors), null, 2)}\n` },
    { kind: 'text', path: ICON_PATHS.favicon, content: favicon },
    { kind: 'png', path: ICON_PATHS.favicon32, size: 32, svg: favicon },
    { kind: 'png', path: ICON_PATHS.appleTouch, size: 180, svg: maskable },
    { kind: 'png', path: ICON_PATHS.any192, size: 192, svg: any },
    { kind: 'png', path: ICON_PATHS.any512, size: 512, svg: any },
    { kind: 'png', path: ICON_PATHS.maskable512, size: 512, svg: maskable },
    { kind: 'png', path: ICON_PATHS.maskable1024, size: 1024, svg: maskable },
  ];
}
