import {
  conflict,
  CreateDocResponse,
  CreateTaskResponse,
  forbidden,
  notFound,
  validation,
  BeginImportResponse,
  FinishImportResponse,
  RecordImportNoteResponse,
} from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AGENT_ACTOR_ID, DOC_ID, LIST_IN_FOLDER_ID, MCP_TOKEN_ID, SPACE_ID, WORKSPACE_ID } from '../test-kit/fake-core.ts';
import { callTool, createTestMcp, errorOf, listTools, T0 } from '../test-kit/harness.ts';
import { installTracing } from '../test-kit/tracing.ts';

const TRACE_ID = /^[0-9a-f]{32}$/;
const IMPORT_ID = '019a0000-0000-7000-8000-000000007001';
const NOTE_ID = '019a0000-0000-7000-8000-000000007002';
const TASK_ID = '019a0000-0000-7000-8000-000000002001';
const SECRET = 'secret-of-the-content-of-the-note';
const sessionless = { workspaceId: WORKSPACE_ID, actorId: AGENT_ACTOR_ID, tokenId: MCP_TOKEN_ID };

const DESCRIPTION_SHA256 = {
  begin_import: '8fa8db763b0f615d39ff82deb3d08051141aa26aa767b67cef899569b8f536ff',
  record_import_note: '94927d7f9092f7e0f412406e8272fdeb39d71b1e0e2a25fc4032bdda519fdabb',
  finish_import: '0b43a8fee84c89adb75af6f6a7659c332ca64af58b3b9e4dcbde0dd902665566',
  create_task: 'b24f06e5c1e222cc45ca55938e2b59334ed74e77c1c7f82f02dac0e0410e28b6',
  create_doc: 'a17be1f4d199b2a9e0b5a6fdc69823a9d031afdd64dff0e05a53b94096608dce',
} as const;

const began = { response: BeginImportResponse.parse({ importId: IMPORT_ID }), replayed: false };
const recorded = { response: RecordImportNoteResponse.parse({ noteId: NOTE_ID, status: 'imported', unresolvedKept: 2 }), replayed: false };
const finished = {
  response: FinishImportResponse.parse({ importId: IMPORT_ID, imported: 5, failed: 2, unresolvedLinks: 3, finishedAt: '2026-11-19T12:00:00.000Z' }),
  replayed: false,
};

const failing = (error: DomainFailure) => () => Promise.reject(error);

function inputOfFirst(calls: readonly unknown[]): Record<string, unknown> {
  return z.tuple([z.unknown(), z.record(z.string(), z.unknown())]).rest(z.unknown()).parse(calls[0])[1];
}

async function descriptionOf(name: keyof typeof DESCRIPTION_SHA256, core: Partial<Core> = {}) {
  const { app } = createTestMcp({ core });
  const tool = (await listTools(app)).find((entry) => entry.name === name);
  if (tool === undefined) throw new Error(`${name} missing`);
  return tool;
}

describe('[mcp:import-tools] begin_import, record_import_note and finish_import', () => {
  let tracing: ReturnType<typeof installTracing> | undefined;

  afterEach(async () => {
    await tracing?.dispose();
    tracing = undefined;
  });

  it('[mcp:import-tools] begin_import passes the vault, the total, the key and the clock to the core and responds with the importId, replayed and trace_id', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        beginImport: (...args) => {
          calls.push(args);
          return Promise.resolve({ ...began, replayed: true });
        },
      },
    });

    const result = await callTool(app, 'begin_import', { vault: '  Vault  ', total: 12, idempotencyKey: 'imp-1' });

    const traceId = result.structuredContent?.['trace_id'];
    expect(traceId).toMatch(TRACE_ID);
    expect(result.structuredContent).toEqual({ importId: IMPORT_ID, replayed: true, trace_id: traceId });
    expect(calls).toEqual([[{ ...sessionless, traceId }, { vault: 'Vault', total: 12 }, 'imp-1', T0]]);
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ importId: IMPORT_ID, replayed: true, trace_id: traceId }) }]);
  });

  it('[mcp:import-tools] record_import_note passes the imported note split by status and responds with the noteId, the status and how many links were kept', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        recordImportNote: (...args) => {
          calls.push(args);
          return Promise.resolve(recorded);
        },
      },
    });

    const result = await callTool(app, 'record_import_note', {
      importId: IMPORT_ID,
      path: 'Folder/Note.md',
      title: '  Note  ',
      kind: 'doc',
      status: 'imported',
      ref: 'DOC-7',
      tags: ['obsidian'],
      unresolvedLinks: ['Target'],
      idempotencyKey: 'note-1',
    });

    const traceId = result.structuredContent?.['trace_id'];
    expect(result.structuredContent).toEqual({ noteId: NOTE_ID, status: 'imported', unresolvedKept: 2, replayed: false, trace_id: traceId });
    expect(calls).toEqual([
      [
        { ...sessionless, traceId },
        { importId: IMPORT_ID, path: 'Folder/Note.md', title: 'Note', kind: 'doc', status: 'imported', ref: 'DOC-7', tags: ['obsidian'], unresolvedLinks: ['Target'] },
        'note-1',
        T0,
      ],
    ]);
    expect(result.structuredContent?.['status']).toBe('imported');
    expect(JSON.stringify(result)).not.toContain('Folder/Note.md');
  });

  it('[mcp:import-tools] a note that failed carries the code, the raw content and the place; the content never comes back in the text or in the span', async () => {
    tracing = installTracing();
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        recordImportNote: (...args) => {
          calls.push(args);
          return Promise.resolve({ ...recorded, response: RecordImportNoteResponse.parse({ noteId: NOTE_ID, status: 'failed', unresolvedKept: 0 }) });
        },
      },
    });

    const result = await callTool(app, 'record_import_note', {
      importId: IMPORT_ID,
      path: 'Large.md',
      title: 'Large',
      kind: 'doc',
      status: 'failed',
      errorCode: 'doc_too_large',
      rawContent: SECRET,
      location: { kind: 'space', id: SPACE_ID },
      idempotencyKey: 'note-2',
    });

    expect(result.isError).toBeUndefined();
    const input = inputOfFirst(calls);
    expect(input).toEqual({
      importId: IMPORT_ID,
      path: 'Large.md',
      title: 'Large',
      kind: 'doc',
      status: 'failed',
      errorCode: 'doc_too_large',
      rawContent: SECRET,
      location: { kind: 'space', id: SPACE_ID },
      tags: [],
      unresolvedLinks: [],
    });
    expect(result.structuredContent?.['status']).toBe('failed');
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(JSON.stringify(result.structuredContent)).not.toContain(SECRET);
    expect(JSON.stringify(tracing.spansNamed('mcp_tool.call').map((span) => span.attributes))).not.toContain(SECRET);
  });

  it('[mcp:import-tools] record_import_note refuses the field that is extra or missing per status, with the path and without the value, without calling the core', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: { recordImportNote: (...args) => (calls.push(args), Promise.resolve(recorded)) } });
    const base = { importId: IMPORT_ID, path: 'N.md', title: 'N', kind: 'doc', idempotencyKey: 'k' };
    const paths = async (args: Record<string, unknown>) => (errorOf(await callTool(app, 'record_import_note', args)).details?.issues ?? []).map((issue) => issue.path.join('.'));

    expect(await paths({ ...base, status: 'imported' })).toEqual(['arguments.ref']);
    expect(await paths({ ...base, status: 'imported', ref: 'DOC-1', rawContent: SECRET })).toEqual(['arguments.rawContent']);
    expect(await paths({ ...base, status: 'failed' })).toEqual(['arguments.errorCode']);
    expect(await paths({ ...base, status: 'failed', errorCode: 'other', ref: 'DOC-1' })).toEqual(['arguments.ref']);
    expect(await paths({ ...base, status: 'failed', errorCode: 'made-up' })).toEqual(['arguments.errorCode']);
    expect(await paths({ ...base, kind: 'task', status: 'failed', errorCode: 'other', location: { kind: 'space', id: SPACE_ID } })).toEqual(['arguments.location.kind']);
    expect(calls).toEqual([]);
    expect((await callTool(app, 'record_import_note', { ...base, status: 'failed', errorCode: 'other' })).isError).toBeUndefined();
    expect(calls).toHaveLength(1);
    const refused = errorOf(await callTool(app, 'record_import_note', { ...base, status: 'imported', ref: 'DOC-1', rawContent: SECRET }));
    expect(JSON.stringify(refused)).not.toContain(SECRET);
  });

  it('[mcp:import-tools] finish_import passes the job and responds with the counts, the links without a target and the closing', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        finishImport: (...args) => {
          calls.push(args);
          return Promise.resolve(finished);
        },
      },
    });

    const result = await callTool(app, 'finish_import', { importId: IMPORT_ID, idempotencyKey: 'end-1' });

    const traceId = result.structuredContent?.['trace_id'];
    expect(result.structuredContent).toEqual({ importId: IMPORT_ID, imported: 5, failed: 2, unresolvedLinks: 3, finishedAt: '2026-11-19T12:00:00.000Z', replayed: false, trace_id: traceId });
    expect(calls).toEqual([[{ ...sessionless, traceId }, { importId: IMPORT_ID }, 'end-1', T0]]);
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ importId: IMPORT_ID, imported: 5, failed: 2, unresolvedLinks: 3, finishedAt: '2026-11-19T12:00:00.000Z', replayed: false, trace_id: traceId }) }]);
  });

  it('[mcp:import-tools] without a key, without an importId, with a total outside the limit or an empty vault it is validation; none of the three calls the core', async () => {
    const calls: unknown[] = [];
    const record = (...args: unknown[]) => (calls.push(args), Promise.reject(new Error('should not be called')));
    const { app } = createTestMcp({ core: { beginImport: record, recordImportNote: record, finishImport: record } });

    for (const [name, args] of [
      ['begin_import', { vault: 'Vault', total: 5001, idempotencyKey: 'k' }],
      ['begin_import', { vault: '  ', total: 1, idempotencyKey: 'k' }],
      ['begin_import', { vault: 'Vault', total: 1 }],
      ['finish_import', { importId: 'x', idempotencyKey: 'k' }],
      ['finish_import', { importId: IMPORT_ID }],
      ['record_import_note', {}],
    ] as const) {
      expect(errorOf(await callTool(app, name, args)).code).toBe('validation');
    }
    expect(calls).toEqual([]);
  });

  it('[mcp:import-tools] core errors become a structured error: no session is forbidden, a nonexistent job is not_found import, a closed one is import_finished', async () => {
    const run = async (name: string, args: Record<string, unknown>, error: DomainFailure) => {
      const { app } = createTestMcp({ core: { beginImport: failing(error), recordImportNote: failing(error), finishImport: failing(error) } });
      return errorOf(await callTool(app, name, args));
    };
    const note = { importId: IMPORT_ID, path: 'N.md', title: 'N', kind: 'doc', status: 'failed', errorCode: 'other', idempotencyKey: 'k' };

    expect(await run('begin_import', { vault: 'Vault', total: 1, idempotencyKey: 'k' }, new DomainFailure(forbidden()))).toMatchObject({ code: 'forbidden' });
    expect(await run('record_import_note', note, new DomainFailure(notFound('import')))).toMatchObject({ code: 'not_found', details: { resource: 'import' } });
    expect(await run('finish_import', { importId: IMPORT_ID, idempotencyKey: 'k' }, new DomainFailure(notFound('import')))).toMatchObject({ code: 'not_found', details: { resource: 'import' } });
    expect(await run('record_import_note', note, new DomainFailure(validation([{ path: ['importId'], code: 'import_finished' }])))).toMatchObject({
      code: 'validation',
      details: { issues: [{ path: ['importId'], code: 'import_finished' }] },
    });
    expect(await run('record_import_note', note, new DomainFailure(validation([{ path: ['ref'], code: 'source_mismatch' }])))).toMatchObject({ code: 'validation' });
    expect(await run('begin_import', { vault: 'Vault', total: 1, idempotencyKey: 'k' }, new DomainFailure(conflict('idempotency')))).toMatchObject({ code: 'conflict', details: { reason: 'idempotency' } });
  });

  it('[mcp:import-tools] the three descriptions are versioned (sha256 pinned), tell the flow and say which permission they require; the span carries the sha256', async () => {
    tracing = installTracing();
    const { app } = createTestMcp({ core: { beginImport: () => Promise.resolve(began) } });
    const tools = await listTools(app);
    for (const name of ['begin_import', 'record_import_note', 'finish_import'] as const) {
      const tool = tools.find((entry) => entry.name === name);
      expect(createHash('sha256').update(tool?.description ?? '', 'utf8').digest('hex')).toBe(DESCRIPTION_SHA256[name]);
      expect(tool?.annotations.readOnlyHint).toBe(false);
      expect(tool?.description).toContain('permission of your connection');
      expect(tool?.description).toContain('tasks:write or docs:write permission');
      expect(tool?.inputSchema.required).toContain('idempotencyKey');
    }
    const begin = tools.find((entry) => entry.name === 'begin_import');
    for (const fragment of ['create_doc', 'create_task', 'source', 'record_import_note', 'finish_import', 'duplicate']) expect(begin?.description).toContain(fragment);
    const record = tools.find((entry) => entry.name === 'record_import_note');
    for (const fragment of ['rawContent', 'location', '1 MiB', 'unresolvedLinks', 'import_finished', 'import_full', 'retries']) expect(record?.description).toContain(fragment);
    expect(record?.inputSchema.required).toEqual(expect.arrayContaining(['importId', 'path', 'title', 'kind', 'status', 'idempotencyKey']));
    expect(Object.keys(record?.inputSchema.properties ?? {})).toEqual(['importId', 'path', 'title', 'kind', 'status', 'ref', 'errorCode', 'rawContent', 'location', 'tags', 'unresolvedLinks', 'idempotencyKey']);

    await callTool(app, 'begin_import', { vault: 'Vault', total: 1, idempotencyKey: 'k' });
    const [span] = tracing.spansNamed('mcp_tool.call');
    expect(span?.attributes['mcp.tool.name']).toBe('begin_import');
    expect(span?.attributes['mcp.tool.description_sha256']).toBe(DESCRIPTION_SHA256.begin_import);
  });
});

describe('[mcp:stable-source-tools] create_task and create_doc with a stable source and tags', () => {
  const source = { system: 'obsidian', account: 'Vault', externalId: 'Folder/Note.md' } as const;

  it('[mcp:stable-source-tools] create_task passes source and tags to the core; the duplicate is replayed, which with a source means an item with it already existed', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        createTask: (...args) => {
          calls.push(args);
          return Promise.resolve({ response: CreateTaskResponse.parse({ id: TASK_ID, ref: 'TASK-1', revision: 3 }), replayed: true });
        },
      },
    });

    const result = await callTool(app, 'create_task', { listId: LIST_IN_FOLDER_ID, title: 'Task', source, tags: ['obsidian', 'mcp'], idempotencyKey: 'ot-1' });

    const input = inputOfFirst(calls);
    expect(input).toMatchObject({ listId: LIST_IN_FOLDER_ID, title: 'Task', source, tags: ['obsidian', 'mcp'] });
    expect(result.structuredContent).toMatchObject({ id: TASK_ID, ref: 'TASK-1', revision: 3, replayed: true });
    expect(Object.keys(result.structuredContent ?? {}).sort()).toEqual(['id', 'ref', 'replayed', 'revision', 'trace_id']);
    expect((await descriptionOf('create_task')).description).toContain('replayed true on a call with source means an item with this source already existed');
    expect(result.structuredContent?.['ref']).toBe('TASK-1');
  });

  it('[mcp:stable-source-tools] create_doc passes source and tags to createAgentDoc, and the duplicate says it already existed', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({
      core: {
        createAgentDoc: (...args) => {
          calls.push(args);
          return Promise.resolve({ response: CreateDocResponse.parse({ id: DOC_ID, ref: 'DOC-7', revision: 2 }), replayed: true });
        },
      },
    });

    const result = await callTool(app, 'create_doc', { title: 'Note', location: { kind: 'space', id: SPACE_ID }, source, tags: ['a'], idempotencyKey: 'od-1' });

    const input = inputOfFirst(calls);
    expect(input).toMatchObject({ title: 'Note', source, tags: ['a'] });
    expect(result.structuredContent).toMatchObject({ ref: 'DOC-7', replayed: true });
    expect((await descriptionOf('create_doc')).description).toContain('replayed true on a call with source means an item with this source already existed');
  });

  it('[mcp:stable-source-tools] without a source the key replay is only a replay and a new creation is replayed false; the errors source_in_use, source_archived and source_in_trash arrive as validation', async () => {
    const created = { response: CreateTaskResponse.parse({ id: TASK_ID, ref: 'TASK-1', revision: 1 }), replayed: false };
    const { app } = createTestMcp({ core: { createTask: () => Promise.resolve(created) } });
    expect((await callTool(app, 'create_task', { listId: LIST_IN_FOLDER_ID, title: 'New', source, idempotencyKey: 'o-1' })).structuredContent).toMatchObject({ ref: 'TASK-1', revision: 1, replayed: false });
    const again = createTestMcp({ core: { createTask: () => Promise.resolve({ ...created, replayed: true }) } });
    expect((await callTool(again.app, 'create_task', { listId: LIST_IN_FOLDER_ID, title: 'New', idempotencyKey: 'o-2' })).structuredContent).toMatchObject({ ref: 'TASK-1', revision: 1, replayed: true });

    for (const code of ['source_in_use', 'source_archived', 'source_in_trash']) {
      const refused = createTestMcp({ core: { createTask: failing(new DomainFailure(validation([{ path: ['source'], code }]))) } });
      expect(errorOf(await callTool(refused.app, 'create_task', { listId: LIST_IN_FOLDER_ID, title: 'X', source, idempotencyKey: 'o-3' }))).toMatchObject({
        code: 'validation',
        details: { issues: [{ path: ['source'], code }] },
      });
    }
  });

  it('[mcp:stable-source-tools] a source with an unknown system or an empty path and more than 50 tags are validation without calling the core', async () => {
    const calls: unknown[] = [];
    const { app } = createTestMcp({ core: { createTask: (...args) => (calls.push(args), Promise.reject(new Error('no'))) } });
    const run = async (extra: Record<string, unknown>) => errorOf(await callTool(app, 'create_task', { listId: LIST_IN_FOLDER_ID, title: 'X', idempotencyKey: 'k', ...extra }));

    expect((await run({ source: { ...source, system: 'notion' } })).code).toBe('validation');
    expect((await run({ source: { ...source, externalId: '' } })).code).toBe('validation');
    expect((await run({ tags: Array.from({ length: 51 }, (_, index) => `e${String(index)}`) })).code).toBe('validation');
    expect(calls).toEqual([]);
  });

  it('[mcp:stable-source-tools] the new create_task and create_doc descriptions explain the stable source, the duplicate, tags by name and source_archived (sha256 pinned)', async () => {
    for (const name of ['create_task', 'create_doc'] as const) {
      const tool = await descriptionOf(name);
      expect(createHash('sha256').update(tool.description, 'utf8').digest('hex')).toBe(DESCRIPTION_SHA256[name]);
      for (const fragment of ['Stable source', 'source', 'replayed', 'source_in_use', 'source_archived', 'source_in_trash', 'Trash', 'Tags by name', 'created']) {
        expect(tool.description).toContain(fragment);
      }
      expect(Object.keys(tool.inputSchema.properties)).toEqual(expect.arrayContaining(['source', 'tags']));
    }
  });
});
