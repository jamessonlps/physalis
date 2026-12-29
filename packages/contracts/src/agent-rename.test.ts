import { describe, expect, it } from 'vitest';
import {
  MCP_TOOL_NAMES,
  NAME_MAX_LENGTH,
  RenameDocToolInput,
  RenameDocToolOutput,
  RenameFolderToolInput,
  RenameFolderToolOutput,
  RenameListToolInput,
  RenameListToolOutput,
  RenameSpaceToolInput,
  RenameSpaceToolOutput,
  SESSION_WRITE_OPERATIONS,
  TITLE_MAX_LENGTH,
  UndoAgentSessionPreview,
  UndoRename,
} from './index.ts';

const ID = '019a0000-0000-7000-8000-000000001100';
const TRACE_ID = 'a'.repeat(32);
const KEY = 'rename-1';

describe('[contracts:agent-rename-operation] the rename operation and the four rename tools', () => {
  it('[contracts:agent-rename-operation] the four tools are in order after find_tasks, and the renames are writes of the session with their own names', () => {
    expect(MCP_TOOL_NAMES.slice(35, 39)).toEqual(['rename_space', 'rename_folder', 'rename_list', 'rename_doc']);
    for (const name of ['rename_space', 'rename_folder', 'rename_list', 'rename_doc']) expect(SESSION_WRITE_OPERATIONS).toContain(name);
    expect(SESSION_WRITE_OPERATIONS).not.toContain('rename');
    expect(SESSION_WRITE_OPERATIONS).not.toContain('propose_plan');
  });

  it.each([
    ['rename_space', RenameSpaceToolInput],
    ['rename_folder', RenameFolderToolInput],
    ['rename_list', RenameListToolInput],
  ] as const)('[contracts:agent-rename-operation] %s takes id, name and the key: the name is trimmed, 1 to the creation limit, and the id is a UUID', (_name, schema) => {
    const input = { id: ID, name: '  Planning  ', idempotencyKey: KEY };
    expect(schema.parse(input)).toEqual({ id: ID, name: 'Planning', idempotencyKey: KEY });
    expect(schema.safeParse({ ...input, name: 'x'.repeat(NAME_MAX_LENGTH) }).success).toBe(true);
    expect(schema.safeParse({ ...input, name: 'x'.repeat(NAME_MAX_LENGTH + 1) }).success).toBe(false);
    expect(schema.safeParse({ ...input, name: '   ' }).success).toBe(false);
    expect(schema.safeParse({ ...input, id: 'space' }).success).toBe(false);
    expect(schema.safeParse({ id: ID, name: 'A' }).success).toBe(false);
    expect(schema.safeParse({ ...input, idempotencyKey: '' }).success).toBe(false);
  });

  it('[contracts:agent-rename-operation] rename_doc takes the doc by id or ref, the trimmed title up to the title limit and the key', () => {
    const input = { doc: 'DOC-7', title: '  Plan 2027 ', idempotencyKey: KEY };
    expect(RenameDocToolInput.parse(input)).toEqual({ doc: 'DOC-7', title: 'Plan 2027', idempotencyKey: KEY });
    expect(RenameDocToolInput.parse({ ...input, doc: ID }).doc).toBe(ID);
    expect(RenameDocToolInput.safeParse({ ...input, title: 'x'.repeat(TITLE_MAX_LENGTH) }).success).toBe(true);
    expect(RenameDocToolInput.safeParse({ ...input, title: 'x'.repeat(TITLE_MAX_LENGTH + 1) }).success).toBe(false);
    expect(RenameDocToolInput.safeParse({ ...input, title: ' ' }).success).toBe(false);
    expect(RenameDocToolInput.safeParse({ ...input, doc: '' }).success).toBe(false);
    expect(RenameDocToolInput.safeParse({ doc: 'DOC-7', title: 'A' }).success).toBe(false);
  });

  it('[contracts:agent-rename-operation] the outputs carry the name that was left (and the doc revision), replayed and the trace_id, and nothing about the ancestors', () => {
    const outcome = { replayed: false, trace_id: TRACE_ID };
    for (const schema of [RenameSpaceToolOutput, RenameFolderToolOutput, RenameListToolOutput]) {
      const output = { id: ID, name: 'Planning', ...outcome };
      expect(schema.parse(output)).toEqual(output);
      expect(schema.parse({ ...output, spaceId: ID, folderId: ID })).toEqual(output);
      expect(schema.safeParse({ id: ID, name: 'A' }).success).toBe(false);
      expect(schema.safeParse({ ...output, trace_id: 'x' }).success).toBe(false);
    }
    const doc = { id: ID, ref: 'DOC-7', title: 'Plan', revision: 4, ...outcome };
    expect(RenameDocToolOutput.parse(doc)).toEqual(doc);
    expect(RenameDocToolOutput.safeParse({ ...doc, revision: 0 }).success).toBe(false);
    expect(RenameDocToolOutput.safeParse({ ...doc, ref: 'TASK-7' }).success).toBe(false);
  });

  it('[contracts:agent-rename-operation] the undo preview lists the renames with the name from before and the current one, as restore or preserve', () => {
    const rename = { kind: 'space', id: ID, ref: null, effect: 'restore', reason: 'renamed_by_session', detail: { kind: 'rename', from: 'Before', to: 'Now' } };
    expect(UndoRename.parse(rename)).toEqual(rename);
    const doc = { ...rename, kind: 'doc', ref: 'DOC-3' };
    expect(UndoRename.parse(doc)).toEqual(doc);
    const kept = { ...rename, effect: 'preserve', reason: 'changed_after_session' };
    expect(UndoRename.parse(kept)).toEqual(kept);
    expect(UndoRename.safeParse({ ...rename, effect: 'archive' }).success).toBe(false);
    expect(UndoRename.safeParse({ ...rename, kind: 'task' }).success).toBe(false);
    expect(UndoRename.safeParse({ ...rename, detail: null }).success).toBe(false);
    expect(UndoRename.safeParse({ ...rename, detail: { kind: 'rename', from: 'Before' } }).success).toBe(false);
    const preview = { sessionId: ID, items: [], comments: [], docs: [], containers: [], renames: [rename], moves: [], alreadyUndone: 0 };
    expect(UndoAgentSessionPreview.parse(preview)).toEqual(preview);
    expect(UndoAgentSessionPreview.safeParse({ ...preview, renames: undefined }).success).toBe(false);
  });
});
