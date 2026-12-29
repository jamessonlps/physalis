import { readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CATALOG, isOffered } from './catalog.ts';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const EXAMPLE_DIRS = ['packages/ui/src', 'apps/web/src/data/mock-areas', 'apps/web/e2e', 'packages/core/src', 'packages/testing/src', 'packages/evals'];
const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'coverage', 'storybook-static']);
const EXTENSIONS = new Set(['.ts', '.tsx', '.mdx', '.json']);

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const NOT_OFFERED = CATALOG.flatMap((provider) =>
  provider.models
    .filter((model) => !isOffered(model))
    .map((model) => ({
      label: `${provider.id}/${model.id}`,
      patterns: [model.id, model.name].map((text) => new RegExp(`(?<![A-Za-z0-9.-])${escape(text)}(?![A-Za-z0-9.-])`)),
    })),
);

function notOfferedIn(text: string): string[] {
  return NOT_OFFERED.filter(({ patterns }) => patterns.some((pattern) => pattern.test(text))).map(({ label }) => label);
}

function filesOf(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name.startsWith('.') || SKIPPED_DIRS.has(entry.name) ? [] : filesOf(path);
    return EXTENSIONS.has(extname(entry.name)) ? [path] : [];
  });
}

describe('[ai:examples-current-models] the examples use only offered models', () => {
  it('[ai:examples-current-models] finds a retired or blocked model by id or by name, and not an offered one with a similar id', () => {
    expect(NOT_OFFERED.length).toBeGreaterThan(0);
    expect(notOfferedIn("{ id: 'gemini-3.8-flash' }")).toEqual(['google/gemini-3.8-flash']);
    expect(notOfferedIn('modelName: "GPT-6 Astra"')).toEqual(['openai/gpt-6-astra']);
    expect(notOfferedIn('claude-opus-5-5')).toEqual(['anthropic/claude-opus-5-5']);
    expect(notOfferedIn("{ id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra' } and 'gemini-4-neon'")).toEqual([]);
  });

  it('[ai:examples-current-models] no fixture, story, simulated data, E2E or core test mentions a model that left the offer', () => {
    const files = EXAMPLE_DIRS.flatMap(filesOf);
    expect(files.length).toBeGreaterThan(100);
    const stale = files.flatMap((file) => notOfferedIn(readFileSync(join(ROOT, file), 'utf8')).map((model) => `${file}: ${model}`));
    expect(stale).toEqual([]);
  });
});
