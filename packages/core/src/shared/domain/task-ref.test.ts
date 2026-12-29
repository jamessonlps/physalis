import { describe, expect, it } from 'vitest';
import { DomainFailure } from './errors.ts';
import { formatTaskRef, parseTaskLocator, taskRefFrom } from './task-ref.ts';

describe('task ref', () => {
  it('formats the counter number as TASK-<n>', () => {
    expect(formatTaskRef(1)).toBe('TASK-1');
    expect(formatTaskRef(1234)).toBe('TASK-1234');
  });

  it('does not format a number that is not a positive integer', () => {
    expect(() => formatTaskRef(0)).toThrow();
    expect(() => formatTaskRef(1.5)).toThrow();
  });

  it('recognizes the ref in any case and with spaces at the ends, and nothing beyond it', () => {
    expect(taskRefFrom(' task-12 ')).toBe('TASK-12');
    expect(taskRefFrom('TASK-12')).toBe('TASK-12');
    for (const text of ['TASK-012', 'TASK-0', 'TASK-1x', 'TASK 12', 'DOC-12', 'report']) expect(taskRefFrom(text)).toBeNull();
  });

  it('reading accepts an ID or a ref, and rejects the rest with validation on task', () => {
    const id = '019a0000-0000-7000-8000-000000001100';

    expect(parseTaskLocator(id)).toEqual({ by: 'id', id });
    expect(parseTaskLocator('task-7')).toEqual({ by: 'ref', ref: 'TASK-7' });
    let failure: unknown;
    try {
      parseTaskLocator('task seven');
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(DomainFailure);
    expect(failure).toMatchObject({ error: { kind: 'validation', issues: [{ path: ['task'], code: 'invalid_locator' }] } });
  });
});
