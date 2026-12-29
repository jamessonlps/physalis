import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const UI_DIR = path.resolve(import.meta.dirname, '..');
const REPO_DIR = path.resolve(UI_DIR, '../..');
const UI_PREFIX = 'packages/ui/';
const BASE_DIR = path.join(UI_DIR, '.visual/base');
const DIFF_DIR = path.join(UI_DIR, '.visual/diff');

const GLOBAL = /^(src\/styles\/|\.storybook\/|vite\.config\.ts$)/;
const MAX_STORIES = 60;

interface Story {
  id: string;
  title: string;
  file: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function readStories(staticDir: string): Story[] {
  const indexFile = path.join(staticDir, 'index.json');
  if (!existsSync(indexFile)) fail(`Static Storybook missing: ${indexFile}`);
  const index: unknown = JSON.parse(readFileSync(indexFile, 'utf8'));
  const entries = isRecord(index) && isRecord(index['entries']) ? Object.values(index['entries']) : [];
  return entries.flatMap((entry) => {
    if (!isRecord(entry) || entry['type'] !== 'story') return [];
    const { id, title, importPath } = entry;
    if (typeof id !== 'string' || typeof title !== 'string' || typeof importPath !== 'string') return [];
    return [{ id, title, file: UI_PREFIX + importPath.replace(/^\.\//, '') }];
  });
}

function git(...args: string[]): string[] {
  const out = execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd: UI_DIR, encoding: 'utf8' });
  return out.split('\n').filter((line) => line !== '');
}

function changedFiles(baseCommit: string): string[] {
  const tracked = git('diff', '--name-only', '--relative', baseCommit, '--', '.');
  const untracked = git('ls-files', '--others', '--exclude-standard', '--', '.');
  return [...new Set([...tracked, ...untracked])];
}

function importersGraph(): Map<string, string[]> {
  const out = execFileSync(
    'pnpm',
    ['exec', 'depcruise', '--config', '.dependency-cruiser.cjs', '--output-type', 'json', 'packages/ui/src'],
    { cwd: REPO_DIR, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
  );
  const result: unknown = JSON.parse(out);
  const modules = isRecord(result) && Array.isArray(result['modules']) ? result['modules'] : [];
  const importers = new Map<string, string[]>();
  for (const mod of modules) {
    if (!isRecord(mod) || typeof mod['source'] !== 'string' || !Array.isArray(mod['dependencies'])) continue;
    for (const dep of mod['dependencies']) {
      if (!isRecord(dep) || typeof dep['resolved'] !== 'string') continue;
      const list = importers.get(dep['resolved']) ?? [];
      list.push(mod['source']);
      importers.set(dep['resolved'], list);
    }
  }
  return importers;
}

function reach(start: string[], importers: Map<string, string[]>): Set<string> {
  const seen = new Set(start);
  const queue = [...start];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    for (const importer of importers.get(file) ?? []) {
      if (seen.has(importer)) continue;
      seen.add(importer);
      queue.push(importer);
    }
  }
  return seen;
}

function playwright(env: Record<string, string>, ...args: string[]): number {
  const run = spawnSync('pnpm', ['exec', 'playwright', 'test', '--config', 'visual/playwright.config.ts', ...args], {
    cwd: UI_DIR,
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  return run.status ?? 1;
}

const commitFile = path.join(BASE_DIR, 'commit.txt');
if (!existsSync(commitFile)) fail('Visual base missing: run pnpm run visual:base before changing any file.');
const baseCommit = readFileSync(commitFile, 'utf8').trim();

const current = readStories(path.join(UI_DIR, 'storybook-static'));
const baseIds = new Set(readStories(path.join(BASE_DIR, 'storybook-static')).map((story) => story.id));
const currentIds = new Set(current.map((story) => story.id));

const changed = changedFiles(baseCommit);
const globalChanges = changed.filter((file) => GLOBAL.test(file));
const changedRepo = changed.map((file) => UI_PREFIX + file);
const reached = globalChanges.length > 0 ? null : reach(changedRepo, importersGraph());

let affected = current.filter((story) => reached === null || reached.has(story.file));
let reduced = false;
if (affected.length > MAX_STORIES) {
  const direct = new Set(changedRepo);
  const titles = new Set<string>();
  affected = affected.filter((story) => {
    const first = !titles.has(story.title);
    titles.add(story.title);
    return first || direct.has(story.file);
  });
  reduced = true;
}

const compared = affected.filter((story) => baseIds.has(story.id));
const added = current.filter((story) => !baseIds.has(story.id)).map((story) => story.id);
const removed = [...baseIds].filter((id) => !currentIds.has(id));

const report = [
  `Base: ${baseCommit.slice(0, 12)}. Files changed in packages/ui: ${String(changed.length)}.`,
  globalChanges.length > 0 ? `Global change (${globalChanges.join(', ')}): every story is included.` : '',
  reduced ? `More than ${String(MAX_STORIES)} stories affected: the comparison covers the stories of the changed files and the first one of each component or screen.` : '',
  `Compared stories (${String(compared.length)}):`,
  ...compared.map((story) => `  ${story.id}`),
  `New stories, with no base to compare; review them by eye (${String(added.length)}):`,
  ...added.map((id) => `  ${id}`),
  `Removed stories (${String(removed.length)}):`,
  ...removed.map((id) => `  ${id}`),
].filter((line) => line !== '');

rmSync(DIFF_DIR, { recursive: true, force: true });
mkdirSync(DIFF_DIR, { recursive: true });
writeFileSync(path.join(DIFF_DIR, 'report.txt'), `${report.join('\n')}\n`);
console.log(report.join('\n'));

if (compared.length === 0) {
  console.log('No existing story affected: nothing to compare.');
  process.exit(0);
}

const onlyFile = path.join(DIFF_DIR, 'stories.json');
writeFileSync(onlyFile, JSON.stringify(compared.map((story) => story.id)));
const env = { VISUAL_ONLY: onlyFile, VISUAL_REFERENCES_DIR: path.join(DIFF_DIR, 'references') };

console.log('\nCapturing the base...');
if (playwright({ ...env, VISUAL_STATIC_DIR: '.visual/base/storybook-static' }, '--update-snapshots=all') !== 0) {
  fail('The base capture failed.');
}
console.log('\nComparing with the current code...');
const status = playwright({ ...env, VISUAL_TIMEOUT: '5000' });
console.log(
  status === 0
    ? '\nNo difference in the compared stories.'
    : '\nThere are differences: open each one in packages/ui/test-results/ and explain it in the report.',
);
process.exit(status);
