import { CONTRACT_VERSION } from '@physalis/contracts';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CREATE_TASK_OPERATION, normalizeCreateTaskInput } from '../../modules/tasks/index.ts';
import { canonicalJson, requestHash } from './request-hash.ts';

const LIST = '019a0000-0000-7000-8000-000000001100';

describe('[core:request-hash] request hash', () => {
  it('[core:request-hash] the canonical JSON sorts the keys at every level and omits undefined', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: null, y: 'ç' }], c: true }, e: undefined })).toBe(
      '{"a":{"c":true,"d":[3,{"y":"ç","z":null}]},"b":1}',
    );
    expect(canonicalJson('text')).toBe('"text"');
    expect(canonicalJson(null)).toBe('null');
  });

  it('[core:request-hash] is the sha256 of the canonical JSON of version, operation and input', () => {
    const input = { title: 'Plan ahead' };
    const expected = createHash('sha256')
      .update(`{"contractVersion":${String(CONTRACT_VERSION)},"input":{"title":"Plan ahead"},"operation":"create_task"}`)
      .digest('hex');

    expect(requestHash(CREATE_TASK_OPERATION, input)).toBe(expected);
    expect(requestHash(CREATE_TASK_OPERATION, input)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('[core:request-hash] is stable with the order of the keys in the request', () => {
    const one = normalizeCreateTaskInput({ listId: LIST, title: 'Plan ahead', priority: 'urgent', dueDate: '2026-12-01' });
    const other = normalizeCreateTaskInput({ dueDate: '2026-12-01', priority: 'urgent', title: '  Plan ahead ', listId: LIST });

    expect(requestHash(CREATE_TASK_OPERATION, other)).toBe(requestHash(CREATE_TASK_OPERATION, one));
  });

  it('[core:request-hash] a request without a type and a request with the type task have the same hash, and another type changes the hash', () => {
    const withoutType = normalizeCreateTaskInput({ listId: LIST, title: 'Plan ahead' });
    const explicitTask = normalizeCreateTaskInput({ listId: LIST, title: 'Plan ahead', taskType: 'task' });
    const bug = normalizeCreateTaskInput({ listId: LIST, title: 'Plan ahead', taskType: 'bug' });

    expect(requestHash(CREATE_TASK_OPERATION, explicitTask)).toBe(requestHash(CREATE_TASK_OPERATION, withoutType));
    expect(requestHash(CREATE_TASK_OPERATION, bug)).not.toBe(requestHash(CREATE_TASK_OPERATION, withoutType));
  });

  it('[core:request-hash] does not include trace_id: the same request in another trace has the same hash', () => {
    const plain = normalizeCreateTaskInput({ listId: LIST, title: 'Plan ahead' });
    const withTrace = normalizeCreateTaskInput({ listId: LIST, title: 'Plan ahead', trace_id: 'a'.repeat(32), traceId: 'b'.repeat(32) });

    expect(requestHash(CREATE_TASK_OPERATION, withTrace)).toBe(requestHash(CREATE_TASK_OPERATION, plain));
  });

  it('[core:request-hash] changes with the contract version, with the operation and with any field of the request', () => {
    const input = normalizeCreateTaskInput({ listId: LIST, title: 'Plan ahead' });
    const base = requestHash(CREATE_TASK_OPERATION, input);

    expect(requestHash(CREATE_TASK_OPERATION, input, CONTRACT_VERSION + 1)).not.toBe(base);
    expect(requestHash('update_task', input)).not.toBe(base);
    expect(requestHash(CREATE_TASK_OPERATION, { ...input, title: 'Plan ahead!' })).not.toBe(base);
    expect(requestHash(CREATE_TASK_OPERATION, { ...input, priority: 'normal' })).not.toBe(base);
    expect(requestHash(CREATE_TASK_OPERATION, { ...input, taskType: 'bug' })).not.toBe(base);
    expect(requestHash(CREATE_TASK_OPERATION, { ...input, descriptionMd: ' ' })).not.toBe(base);
  });
});
