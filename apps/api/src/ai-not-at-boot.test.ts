import { AiDescriptionPreview, AiFilterPreview, AiSubtasksPreview, SpaceId, type AiListContext, type AiTaskContext } from '@physalis/contracts';
import type { ApiCore } from '@physalis/core';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { BEARER, createTestApp, jsonInit, TEST_AI, WORKSPACE_ID } from '../test-kit/fake-core.ts';

const API_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MAIN = resolve(API_DIR, 'src/main.ts');

const APP_ACTION_MODULES = ['app-actions.ts', 'app-output.ts', 'app-prompts.ts', 'fake-app.ts'] as const;

function startupImports(source: string): string[] {
  return [...source.matchAll(/^import\s+(?!type\s)(?:[^'";]*?\sfrom\s+)?'([^']+)';/gm)].map(([, specifier = '']) =>
    specifier.startsWith('.') ? pathToFileURL(resolve(dirname(MAIN), specifier)).href : specifier,
  );
}

const child = (imports: readonly string[]): string => `
import { registerHooks } from 'node:module';
const loaded = [];
registerHooks({ load(url, context, next) { loaded.push(url); return next(url, context); } });
await Promise.all(${JSON.stringify(imports)}.map((specifier) => import(specifier)));
const startup = [...loaded];
const { loadAppActions } = await import('@physalis/ai');
await loadAppActions();
process.stdout.write(JSON.stringify({ startup, afterLoad: loaded }));
`;

const Loaded = z.object({ startup: z.array(z.string()), afterLoad: z.array(z.string()) });

const fromAi = (urls: readonly string[]): string[] =>
  urls.filter((url) => url.includes('/packages/ai/src/')).map((url) => url.slice(url.lastIndexOf('/') + 1));

describe('[api:ai-app-outside-startup] the AI actions in the app stay out of the API\'s startup', () => {
  it('the startup graph does not load the app\'s action modules, and loadAppActions loads them on the first action', async () => {
    const imports = startupImports(readFileSync(MAIN, 'utf8'));
    expect(imports).toEqual(expect.arrayContaining(['@physalis/ai', pathToFileURL(resolve(API_DIR, 'src/app.ts')).href]));
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', child(imports)], { cwd: API_DIR, maxBuffer: 16 * 1024 * 1024 });
    const { startup, afterLoad } = Loaded.parse(JSON.parse(stdout));

    expect(fromAi(startup)).toContain('index.ts');
    expect(fromAi(startup).filter((name) => APP_ACTION_MODULES.some((module) => module === name))).toEqual([]);
    expect(fromAi(afterLoad)).toEqual(expect.arrayContaining(['app-actions.ts', 'app-output.ts', 'app-prompts.ts']));
  }, 60_000);

  it('the reading of main.ts imports catches named, side-effect and multi-line imports, and leaves out the import type', () => {
    const source = [
      "import { a } from '@x/a';",
      "import type { B } from '@x/b';",
      "import '@x/c';",
      'import {',
      '  d,',
      '  e,',
      "} from './d.ts';",
      "const f = await import('@x/f');",
    ].join('\n');
    expect(startupImports(source)).toEqual(['@x/a', '@x/c', pathToFileURL(resolve(API_DIR, 'src/d.ts')).href]);
  });

  it('the three previews, with the actions loaded on the first call, answer 200 with the fake provider', async () => {
    const reserved: string[] = [];
    const budget: Partial<ApiCore> = {
      reserveAiCall: (_ctx, input) => {
        reserved.push(input.feature);
        return Promise.resolve({ usageId: input.callId, provider: input.provider, day: '2026-11-19', reservedMicros: input.estimateMicros, expiresAt: '2026-11-19T12:03:00.000Z' });
      },
      settleAiCall: (_ctx, usageId, input) => Promise.resolve({ usageId, state: 'settled', chargedMicros: input.costMicros }),
      releaseAiCall: (_ctx, usageId) => Promise.resolve({ usageId, state: 'released' }),
    };
    const task: AiTaskContext = {
      spaceId: SpaceId.parse(randomUUID()),
      localOnly: false,
      title: 'Fix the login',
      taskType: 'bug',
      description: '',
      parentTitle: null,
      subtasks: [],
      checklist: [],
      comments: [],
      counts: { subtasks: 0, checklist: 0, comments: 0 },
    };
    const list: AiListContext = { spaceId: task.spaceId, localOnly: false, fields: [], statuses: [], people: [], tags: [] };
    const { app } = createTestApp({
      core: { ...budget, getTaskAiContext: () => Promise.resolve(task), getListAiContext: () => Promise.resolve(list) },
      ai: TEST_AI,
    });
    const post = (path: string, body: unknown): Promise<Response> =>
      Promise.resolve(app.request(`/workspaces/${WORKSPACE_ID}${path}`, jsonInit(body, BEARER)));

    const responses = await Promise.all([
      post('/tasks/TASK-1/ai/description', {}),
      post('/tasks/TASK-1/ai/subtasks', {}),
      post(`/lists/${randomUUID()}/ai/filter`, { phrase: 'urgent tasks', today: '2026-11-19' }),
    ]);

    expect(responses.map((response) => response.status)).toEqual([200, 200, 200]);
    const [description, subtasks, filter] = await Promise.all(responses.map((response) => response.json()));
    expect(AiDescriptionPreview.parse(description).provider).toBe('fake');
    expect(AiSubtasksPreview.parse(subtasks).titles.length).toBeGreaterThan(0);
    expect(AiFilterPreview.parse(filter).model).toBe('fake-chat');
    expect(reserved.sort()).toEqual(['filter_phrase', 'task_description', 'task_subtasks']);
  });
});
