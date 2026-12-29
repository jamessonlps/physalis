import { createHash } from 'node:crypto';

import type { AppIconOutput, PngOutput } from './icons.ts';
import { pngSize, sourceHashOf, withSourceHash } from './png.ts';

export interface AppIconsIo {
  readPublic(path: string): Promise<Uint8Array | null>;
  writePublic(path: string, data: Uint8Array | string): Promise<void>;
  readIndexHtml(): Promise<string>;
  writeIndexHtml(html: string): Promise<void>;
  rasterize(svg: string, size: number): Promise<Uint8Array>;
}

export interface SyncResult {
  problems: string[];
  count: number;
}

export function pngSourceHash(output: Pick<PngOutput, 'svg' | 'size'>): string {
  return createHash('sha256').update(`${String(output.size)}\n${output.svg}`).digest('hex');
}

const THEME_COLOR_META = /<meta name="theme-color"[^>]*>/;

function pngProblem(output: PngOutput, current: Uint8Array): string | null {
  let size: { width: number; height: number };
  let hash: string | null;
  try {
    size = pngSize(current);
    hash = sourceHashOf(current);
  } catch (error) {
    return `${output.path}: unreadable PNG (${String(error)})`;
  }
  if (size.width !== output.size || size.height !== output.size) {
    return `${output.path}: ${String(size.width)}x${String(size.height)}, expected ${String(output.size)}x${String(output.size)}`;
  }
  if (hash === null) return `${output.path}: without the source hash`;
  if (hash !== pngSourceHash(output)) return `${output.path}: drawn from an older source`;
  return null;
}

async function syncOutput(io: AppIconsIo, output: AppIconOutput, check: boolean): Promise<string | null> {
  const current = await io.readPublic(output.path);
  if (output.kind === 'text') {
    if (current !== null && Buffer.from(current).toString('utf8') === output.content) return null;
    if (check) return current === null ? `${output.path}: missing` : `${output.path}: differs from the generated one`;
    await io.writePublic(output.path, output.content);
    return null;
  }
  const problem = current === null ? `${output.path}: missing` : pngProblem(output, current);
  if (problem === null) return null;
  if (check) return problem;
  const drawn = await io.rasterize(output.svg, output.size);
  const size = pngSize(drawn);
  if (size.width !== output.size || size.height !== output.size) {
    throw new Error(`${output.path}: the drawing came out ${String(size.width)}x${String(size.height)}, expected ${String(output.size)}x${String(output.size)}`);
  }
  await io.writePublic(output.path, withSourceHash(drawn, pngSourceHash(output)));
  return null;
}

async function syncIndexHtml(io: AppIconsIo, meta: string, check: boolean): Promise<string | null> {
  const html = await io.readIndexHtml();
  const current = THEME_COLOR_META.exec(html)?.[0];
  if (current === undefined) return 'index.html: without the <meta name="theme-color"> (it goes before /theme.js)';
  if (current === meta) return null;
  if (check) return 'index.html: the theme-color meta differs from the generated one';
  await io.writeIndexHtml(html.replace(THEME_COLOR_META, meta));
  return null;
}

export async function syncAppIcons(io: AppIconsIo, outputs: AppIconOutput[], meta: string, options: { check: boolean }): Promise<SyncResult> {
  const problems: string[] = [];
  for (const output of outputs) {
    const problem = await syncOutput(io, output, options.check);
    if (problem !== null) problems.push(problem);
  }
  const htmlProblem = await syncIndexHtml(io, meta, options.check);
  if (htmlProblem !== null) problems.push(htmlProblem);
  return { problems, count: outputs.length + 1 };
}
