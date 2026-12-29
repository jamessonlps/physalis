import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { DocIdOrRef, FileIdOrRef, ItemIdOrRef, TaskIdOrRef } from './ids.ts';

const UUID = '019a0000-0000-7000-8000-000000001100';

describe('[contracts:task-id-or-ref] the id or the ref of a task or a doc, in one field', () => {
  it('[contracts:task-id-or-ref] TaskIdOrRef takes the UUID and the TASK ref, and refuses the rest', () => {
    for (const value of [UUID, UUID.toUpperCase(), 'TASK-1', 'TASK-12', 'TASK-907']) expect(TaskIdOrRef.safeParse(value).success).toBe(true);
    for (const value of ['TASK-0', 'TASK-01', 'task-1', 'TASK-', 'TASK-1a', 'DOC-1', 'FILE-1', '', ' TASK-1', 'TASK-1 ', '019a0000-0000-7000-8000-00000000110', `${UUID}0`, 'x-019a0000-0000-7000-8000-000000001100']) {
      expect(TaskIdOrRef.safeParse(value).success, value).toBe(false);
    }
    expect(TaskIdOrRef.safeParse(12).success).toBe(false);
  });

  it('[contracts:task-id-or-ref] DocIdOrRef takes the UUID and the DOC ref, and refuses the rest', () => {
    for (const value of [UUID, UUID.toUpperCase(), 'DOC-1', 'DOC-7', 'DOC-1000']) expect(DocIdOrRef.safeParse(value).success).toBe(true);
    for (const value of ['DOC-0', 'DOC-01', 'doc-1', 'DOC-', 'TASK-1', 'FILE-1', '', 'DOC-1 ', '019a0000-0000-7000-8000-00000000110']) {
      expect(DocIdOrRef.safeParse(value).success, value).toBe(false);
    }
  });

  it('[contracts:task-id-or-ref] the JSON Schema of each one is a string with one pattern and no anyOf', () => {
    for (const [schema, ref] of [
      [TaskIdOrRef, 'TASK-12'],
      [DocIdOrRef, 'DOC-12'],
    ] as const) {
      const json = z.toJSONSchema(schema, { io: 'input' });
      expect(json.type).toBe('string');
      expect(json).not.toHaveProperty('anyOf');
      expect(json).not.toHaveProperty('oneOf');
      const pattern = new RegExp(String(json.pattern));
      expect(pattern.test(ref)).toBe(true);
      expect(pattern.test(UUID)).toBe(true);
      expect(pattern.test('nope')).toBe(false);
    }
  });

  it('[contracts:task-id-or-ref] a nullable one gets the null branch and the same pattern in the other', () => {
    const json = z.toJSONSchema(TaskIdOrRef.nullable(), { io: 'input' });
    const branches = z.array(z.record(z.string(), z.unknown())).parse(json.anyOf);
    expect(branches).toHaveLength(2);
    expect(branches[0]).toMatchObject({ type: 'string' });
    expect(new RegExp(String(branches[0]?.['pattern'])).test('TASK-5')).toBe(true);
    expect(branches[1]).toEqual({ type: 'null' });
  });

  it('[contracts:item-id-or-ref] ItemIdOrRef takes the UUID, TASK-n and DOC-n, and FileIdOrRef the UUID and FILE-n, and both refuse the rest', () => {
    for (const value of [UUID, UUID.toUpperCase(), 'TASK-1', 'TASK-907', 'DOC-1', 'DOC-1000']) expect(ItemIdOrRef.safeParse(value).success, value).toBe(true);
    for (const value of ['TASK-0', 'DOC-01', 'FILE-1', 'task-1', 'doc-1', 'TASK-', 'DOC-1a', '', ' DOC-1', 'DOC-1 ', '019a0000-0000-7000-8000-00000000110', `${UUID}0`]) {
      expect(ItemIdOrRef.safeParse(value).success, value).toBe(false);
    }
    for (const value of [UUID, UUID.toUpperCase(), 'FILE-1', 'FILE-30']) expect(FileIdOrRef.safeParse(value).success, value).toBe(true);
    for (const value of ['FILE-0', 'FILE-01', 'TASK-1', 'DOC-1', 'file-1', 'FILE-', '', 'FILE-1 ', '019a0000-0000-7000-8000-00000000110']) {
      expect(FileIdOrRef.safeParse(value).success, value).toBe(false);
    }
    expect(ItemIdOrRef.safeParse(7).success).toBe(false);
    expect(FileIdOrRef.safeParse(7).success).toBe(false);
  });

  it('[contracts:item-id-or-ref] the JSON Schema of each one is a string with one pattern and no anyOf', () => {
    for (const [schema, refs, rejected] of [
      [ItemIdOrRef, ['TASK-12', 'DOC-12'], 'FILE-12'],
      [FileIdOrRef, ['FILE-12'], 'TASK-12'],
    ] as const) {
      const json = z.toJSONSchema(schema, { io: 'input' });
      expect(json.type).toBe('string');
      expect(json).not.toHaveProperty('anyOf');
      expect(json).not.toHaveProperty('oneOf');
      const pattern = new RegExp(String(json.pattern));
      for (const ref of refs) expect(pattern.test(ref)).toBe(true);
      expect(pattern.test(UUID)).toBe(true);
      expect(pattern.test(rejected)).toBe(false);
      expect(pattern.test('nope')).toBe(false);
    }
  });
});
