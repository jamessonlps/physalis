import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AGENT_CHECKLIST_OPS_MAX,
  AgentChecklistOp,
  AgentSetTaskFieldsInput,
  AgentSetTaskParentInput,
  AgentSetTaskTagsInput,
  AgentUpdateChecklistInput,
  AgentUpdateChecklistResponse,
  FIELD_VALUE_CHANGES_MAX,
  MCP_TOOL_NAMES,
  SetTaskFieldsToolInput,
  SetTaskFieldsToolOutput,
  SetTaskParentToolInput,
  SetTaskParentToolOutput,
  SetTaskTagsToolInput,
  SetTaskTagsToolOutput,
  TAG_IDS_MAX,
  TAG_NAME_MAX,
  TaskContentSummary,
  UpdateChecklistToolInput,
  UpdateChecklistToolOutput,
} from './index.ts';

const ID = '019a0000-0000-7000-8000-000000004100';
const OTHER = '019a0000-0000-7000-8000-000000004101';
const TRACE_ID = 'c'.repeat(32);
const KEY = 'edit-1';

const outcome = { replayed: false, trace_id: TRACE_ID };

describe('[contracts:mcp-extended-edit] the four task content editing tools', () => {
  it('[contracts:mcp-extended-edit] come after the import tools, in that order', () => {
    expect(MCP_TOOL_NAMES.slice(17, 21)).toEqual(['set_task_tags', 'set_task_fields', 'update_checklist', 'set_task_parent']);
  });

  it('[contracts:mcp-extended-edit] set_task_tags: ref, revision and key required, add and remove by name, at least one tag and a cap', () => {
    const input = { ref: 'TASK-12', expectedRevision: 3, add: [' urgent ', 'Backend'], remove: ['old'], idempotencyKey: KEY };
    expect(SetTaskTagsToolInput.parse(input)).toEqual({ ...input, add: ['urgent', 'Backend'] });
    expect(SetTaskTagsToolInput.safeParse({ ref: 'TASK-12', expectedRevision: 3, add: ['a'], idempotencyKey: KEY }).success).toBe(true);
    expect(SetTaskTagsToolInput.safeParse({ ref: 'TASK-12', expectedRevision: 3, remove: ['a'], idempotencyKey: KEY }).success).toBe(true);
    for (const bad of [
      { ...input, ref: 'FILE-1' },
      { ...input, ref: 'DOC-1' },
      { ...input, expectedRevision: 0 },
      { ...input, idempotencyKey: undefined },
      { ref: 'TASK-12', expectedRevision: 3, idempotencyKey: KEY },
      { ref: 'TASK-12', expectedRevision: 3, add: [], remove: [], idempotencyKey: KEY },
      { ...input, add: ['  '] },
      { ...input, add: ['x'.repeat(TAG_NAME_MAX + 1)] },
      { ...input, add: Array.from({ length: TAG_IDS_MAX + 1 }, (_, index) => `t${String(index)}`) },
    ]) {
      expect(SetTaskTagsToolInput.safeParse(bad).success, JSON.stringify(bad).slice(0, 80)).toBe(false);
    }
    expect(AgentSetTaskTagsInput.safeParse({ expectedRevision: 1 }).success).toBe(true);
    const output = { id: ID, ref: 'TASK-12', revision: 4, tags: [{ id: OTHER, name: 'urgent', color: 'gray' }], ...outcome };
    expect(SetTaskTagsToolOutput.parse(output)).toEqual(output);
    expect(SetTaskTagsToolOutput.safeParse({ ...output, revision: 0 }).success).toBe(false);
  });

  it('[contracts:mcp-extended-edit] set_task_fields: 1 to 50 changes, a null value clears it and the value type is text, number or null', () => {
    const input = { ref: 'TASK-12', expectedRevision: 2, values: [{ fieldId: ID, value: 'text' }, { fieldId: OTHER, value: 3 }, { fieldId: ID, value: null }], idempotencyKey: KEY };
    expect(SetTaskFieldsToolInput.parse(input)).toEqual(input);
    const many = (count: number) => Array.from({ length: count }, () => ({ fieldId: ID, value: 1 }));
    expect(AgentSetTaskFieldsInput.safeParse({ expectedRevision: 2, values: many(FIELD_VALUE_CHANGES_MAX) }).success).toBe(true);
    for (const bad of [
      { ...input, values: [] },
      { ...input, values: many(FIELD_VALUE_CHANGES_MAX + 1) },
      { ...input, values: [{ fieldId: 'x', value: 1 }] },
      { ...input, values: [{ fieldId: ID, value: true }] },
      { ...input, values: [{ fieldId: ID }] },
      { ...input, expectedRevision: 1.5 },
    ]) {
      expect(SetTaskFieldsToolInput.safeParse(bad).success).toBe(false);
    }
    const output = { id: ID, ref: 'TASK-12', revision: 3, fields: { [ID]: 'text', [OTHER]: 3 }, ...outcome };
    expect(SetTaskFieldsToolOutput.parse(output)).toEqual(output);
  });

  it('[contracts:mcp-extended-edit] update_checklist: the four operations, add_item with id or name (only one), 1 to 50 operations', () => {
    const ops = [
      { op: 'create_checklist', name: 'Plan' },
      { op: 'add_item', checklistName: 'Plan', text: 'First step' },
      { op: 'add_item', checklistId: ID, text: 'Second' },
      { op: 'rename_item', itemId: OTHER, text: 'New text' },
      { op: 'set_item_checked', itemId: OTHER, checked: false },
    ];
    const input = { ref: 'TASK-12', expectedRevision: 2, ops, idempotencyKey: KEY };
    expect(UpdateChecklistToolInput.parse(input)).toEqual(input);
    const repeated = (count: number) => Array.from({ length: count }, () => ({ op: 'create_checklist', name: 'x' }));
    expect(AgentUpdateChecklistInput.safeParse({ expectedRevision: 2, ops: repeated(AGENT_CHECKLIST_OPS_MAX) }).success).toBe(true);
    expect(AgentUpdateChecklistInput.safeParse({ expectedRevision: 2, ops: repeated(AGENT_CHECKLIST_OPS_MAX + 1) }).success).toBe(false);
    expect(AgentUpdateChecklistInput.safeParse({ expectedRevision: 2, ops: [] }).success).toBe(false);
    for (const bad of [
      { op: 'add_item', text: 'no list' },
      { op: 'add_item', checklistId: ID, checklistName: 'Plan', text: 'both of them' },
      { op: 'add_item', checklistName: 'Plan', text: '   ' },
      { op: 'create_checklist', name: '' },
      { op: 'rename_item', itemId: 'x', text: 'a' },
      { op: 'set_item_checked', itemId: OTHER },
      { op: 'delete_item', itemId: OTHER },
      { op: 'delete_checklist', checklistId: ID },
    ]) {
      expect(AgentChecklistOp.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    const result = { op: 'create_checklist', checklistId: ID, itemId: null, changed: true };
    const output = { id: ID, ref: 'TASK-12', revision: 3, results: [result, { op: 'add_item', checklistId: ID, itemId: OTHER, changed: true }] };
    expect(UpdateChecklistToolOutput.parse({ ...output, ...outcome })).toEqual({ ...output, ...outcome });
    expect(AgentUpdateChecklistResponse.safeParse({ ...output, results: [] }).success).toBe(false);
  });

  it('[contracts:mcp-extended-edit] set_task_parent: the parent by ref or null (saying so is required), and the response carries the ref of the parent', () => {
    const input = { ref: 'TASK-12', expectedRevision: 2, parentRef: 'TASK-7', idempotencyKey: KEY };
    expect(SetTaskParentToolInput.parse(input)).toEqual(input);
    expect(SetTaskParentToolInput.parse({ ...input, parentRef: null }).parentRef).toBeNull();
    expect(SetTaskParentToolInput.safeParse({ ref: 'TASK-12', expectedRevision: 2, idempotencyKey: KEY }).success).toBe(false);
    expect(SetTaskParentToolInput.parse({ ...input, ref: ID, parentRef: OTHER })).toMatchObject({ ref: ID, parentRef: OTHER });
    expect(SetTaskParentToolInput.safeParse({ ...input, parentRef: 'DOC-7' }).success).toBe(false);
    expect(AgentSetTaskParentInput.parse({ expectedRevision: 2, parentTaskId: null }).parentTaskId).toBeNull();
    expect(AgentSetTaskParentInput.safeParse({ expectedRevision: 2, parentTaskId: 'TASK-7' }).success).toBe(false);
    const output = { id: ID, ref: 'TASK-12', revision: 3, parentTaskId: OTHER, parentRef: 'TASK-7', ...outcome };
    expect(SetTaskParentToolOutput.parse(output)).toEqual(output);
    expect(SetTaskParentToolOutput.parse({ ...output, parentTaskId: null, parentRef: null }).parentRef).toBeNull();
  });

  it('[contracts:mcp-extended-edit] none of the four accepts workspace, actor or session, and the input JSON Schema carries the descriptions', () => {
    for (const schema of [SetTaskTagsToolInput, SetTaskFieldsToolInput, UpdateChecklistToolInput, SetTaskParentToolInput]) {
      const json = z.toJSONSchema(schema, { io: 'input' });
      expect(Object.keys(json.properties ?? {})).toEqual(expect.arrayContaining(['ref', 'expectedRevision', 'idempotencyKey']));
      for (const hidden of ['workspaceId', 'actorId', 'sessionId']) expect(Object.keys(json.properties ?? {})).not.toContain(hidden);
      expect(JSON.stringify(json.properties?.['expectedRevision'])).toContain('get_item');
    }
  });

  it('[contracts:mcp-extended-edit] the task summary carries the active fields (id, type, options and value)', () => {
    const summary = {
      checklists: [],
      fields: [
        { id: ID, name: 'Effort', type: 'dropdown', options: [{ id: OTHER, label: 'Highest' }], value: OTHER },
        { id: OTHER, name: 'Notes', type: 'text', options: [], value: null },
      ],
      comments: { total: 0, latest: [] },
    };
    expect(TaskContentSummary.parse(summary)).toEqual(summary);
    expect(TaskContentSummary.safeParse({ ...summary, fields: undefined }).success).toBe(false);
    expect(TaskContentSummary.safeParse({ ...summary, fields: [{ ...summary.fields[0], type: 'boolean' }] }).success).toBe(false);
  });
});
