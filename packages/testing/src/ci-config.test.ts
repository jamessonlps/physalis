import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const WORKFLOWS = ['.github/workflows/ci.yml', '.github/workflows/weekly.yml'] as const;

function readFromRepo(path: string): string {
  return readFileSync(join(import.meta.dirname, '../../..', path), 'utf8');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readJson(path: string): Record<string, unknown> {
  const value: unknown = JSON.parse(readFromRepo(path));
  if (!isRecord(value)) throw new Error(`${path} is not a JSON object`);
  return value;
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function indentation(line: string): number {
  return line.length - line.trimStart().length;
}

function activeLines(yaml: string): string[] {
  return yaml.split('\n').filter((line) => line.trim() !== '' && !line.trimStart().startsWith('#'));
}

function triggers(yaml: string): string[] {
  const lines = yaml.split('\n');
  const start = lines.indexOf('on:');
  if (start < 0) throw new Error('on: block not found');
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(line)) break;
    body.push(line.trim());
  }
  return body;
}

function jobBlock(yaml: string, id: string): string {
  const lines = yaml.split('\n');
  const start = lines.indexOf(`  ${id}:`);
  if (start < 0) return '';
  const next = lines.findIndex((line, i) => i > start && /^ {2}[\w-]+:$/.test(line));
  return lines.slice(start, next < 0 ? undefined : next).join('\n');
}

function linesOf(content: string): string[] {
  return content.split('\n').map((line) => line.trim());
}

describe('CI off until the user decides', () => {
  it('[testing:ci-disabled-until-decision] both workflows only enable workflow_dispatch; push, pull_request and schedule stay commented out', () => {
    for (const path of WORKFLOWS) {
      expect(triggers(readFromRepo(path)), path).toEqual(['workflow_dispatch:']);
    }
    const ci = readFromRepo('.github/workflows/ci.yml');
    expect(ci).toMatch(/^\s*# push:\s*$/m);
    expect(ci).toMatch(/^\s*# pull_request:\s*$/m);
    const weekly = readFromRepo('.github/workflows/weekly.yml');
    expect(weekly).toMatch(/^\s*# schedule:\s*$/m);
    expect(weekly).toMatch(/^\s*#\s+- cron: '0 8 \* \* 1'\s*$/m);
  });
});

describe('pinned actions and timeouts', () => {
  it('[testing:ci-pinned-actions] every action is pinned by a 40-character SHA with the version in the comment, every checkout has no saved credentials and every job has a timeout', () => {
    for (const path of WORKFLOWS) {
      const yaml = readFromRepo(path);
      const lines = yaml.split('\n');
      for (const [i, line] of lines.entries()) {
        if (!/^\s*- uses: /.test(line)) continue;
        expect(line, path).toMatch(/^\s*- uses: [\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
        if (!line.includes('actions/checkout@')) continue;
        const dash = line.indexOf('-');
        const step = [line];
        for (const other of lines.slice(i + 1)) {
          if (other.trim() !== '' && indentation(other) <= dash) break;
          step.push(other);
        }
        expect(step.join('\n'), path).toContain('persist-credentials: false');
      }
      const jobs = yaml.slice(yaml.indexOf('\njobs:'));
      const count = activeLines(jobs).filter((line) => /^ {2}[\w-]+:$/.test(line)).length;
      expect(count, path).toBeGreaterThan(0);
      expect(activeLines(jobs).filter((line) => /^\s+runs-on:/.test(line)).length, path).toBe(count);
      expect(activeLines(jobs).filter((line) => /^\s+timeout-minutes:/.test(line)).length, path).toBe(
        count,
      );
    }
  });
});

describe('jobs and commands', () => {
  it('[testing:ci-jobs-and-commands] ci.yml has backend, web and audit jobs with the decided commands, and the audit does not fail the flow', () => {
    const ci = readFromRepo('.github/workflows/ci.yml');
    const backend = linesOf(jobBlock(ci, 'backend'));
    expect(backend).toContain('name: Backend');
    expect(backend).toContain('timeout-minutes: 30');
    expect(backend).toContain('- run: pnpm install --frozen-lockfile');
    expect(backend).toContain('- run: pnpm run check');
    expect(backend).toContain('- run: pnpm run test:int:coverage');

    const web = linesOf(jobBlock(ci, 'web'));
    expect(web).toContain('name: Web');
    expect(web).toContain('timeout-minutes: 45');
    expect(web).toContain('- run: pnpm install --frozen-lockfile');
    expect(web).toContain('- run: pnpm --filter @physalis/web run build');
    expect(web).toContain('- run: pnpm --filter @physalis/ui run build-storybook');
    expect(web).toContain('- run: pnpm --filter @physalis/web exec playwright install --with-deps chromium');
    expect(web).toContain('- run: pnpm --filter @physalis/web run e2e');

    const audit = jobBlock(ci, 'audit');
    expect(linesOf(audit)).toContain('name: Dependency audit (informational)');
    expect(linesOf(audit)).toContain('timeout-minutes: 10');
    expect(audit).toMatch(/^ {4}continue-on-error: true$/m);
    expect(linesOf(audit)).toContain('- run: pnpm audit --prod');
  });

  it('[testing:ci-jobs-and-commands] the weekly routine has the production verification and the API memory check, queued without cancelling the run in progress', () => {
    const weekly = readFromRepo('.github/workflows/weekly.yml');
    expect(linesOf(weekly)).toContain('group: weekly-${{ github.ref }}');
    expect(linesOf(weekly)).toContain('cancel-in-progress: false');

    const production = linesOf(jobBlock(weekly, 'prod-verify'));
    expect(production).toContain('name: Production environment check');
    expect(production).toContain('timeout-minutes: 60');
    expect(production).toContain('- run: pnpm --filter @physalis/web exec playwright install --with-deps chromium');
    expect(production).toContain('- run: pnpm run prod:verify');

    const memoryJob = linesOf(jobBlock(weekly, 'memory'));
    expect(memoryJob).toContain('name: API memory');
    expect(memoryJob).toContain('timeout-minutes: 30');
    expect(memoryJob).toContain('- run: pnpm --filter @physalis/api run measure:memory');
  });
});

describe('turbo', () => {
  it('[testing:turbo-no-serialize] typecheck and lint depend only on transit, which follows the dependencies transit; build and build-storybook keep ^build', () => {
    const tasks = readJson('turbo.json')['tasks'];
    if (!isRecord(tasks)) throw new Error('turbo.json has no tasks');
    const dependsOn = (name: string): unknown => {
      const task = tasks[name];
      return isRecord(task) ? task['dependsOn'] : undefined;
    };
    expect(dependsOn('transit')).toEqual(['^transit']);
    expect(dependsOn('typecheck')).toEqual(['transit']);
    expect(dependsOn('lint')).toEqual(['transit']);
    expect(dependsOn('build')).toEqual(['^build']);
    expect(dependsOn('build-storybook')).toEqual(['^build']);
  });
});

describe('Renovate', () => {
  it('[testing:renovate-age-and-exact-version] Renovate pins exact versions, waits 14 days and only updates npm and GitHub Actions', () => {
    const renovate = readJson('renovate.json');
    expect(renovate['rangeStrategy']).toBe('pin');
    expect(renovate['internalChecksFilter']).toBe('strict');
    expect(renovate['enabledManagers']).toEqual(['npm', 'github-actions']);
    const age = /^(\d+) days?$/.exec(textOf(renovate['minimumReleaseAge']));
    expect(Number(age?.[1] ?? 0)).toBeGreaterThanOrEqual(14);
  });
});
