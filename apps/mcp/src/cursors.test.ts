import { DomainFailure, requestHash } from '@physalis/core';
import { describe, expect, it } from 'vitest';
import { decodeMcpCursor, encodeMcpCursor, type CursorScope } from './cursors.ts';

const ITEM: CursorScope = { kind: 'item', taskId: '019a0000-0000-7000-8000-000000002001', revision: 3 };

function failureOf(attempt: () => unknown) {
  try {
    attempt();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have failed');
}

const envelope = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');

describe('get_item cursor (the search one is the core keyset)', () => {
  it('returns the position the cursor stored', () => {
    expect(decodeMcpCursor(encodeMcpCursor(ITEM, 1200), ITEM)).toBe(1200);
  });

  it('is opaque base64url: does not show the task', () => {
    expect(encodeMcpCursor(ITEM, 7)).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(encodeMcpCursor(ITEM, 7), 'base64url').toString('utf8')).not.toContain(ITEM.taskId);
  });

  it.each([
    ['text that is not canonical base64url', '###'],
    ['base64url that is not JSON', Buffer.from('not json', 'utf8').toString('base64url')],
    ['JSON of another version', envelope({ v: 2, t: 'item', h: 'x', o: 0 })],
    ['JSON with an extra field', envelope({ v: 1, t: 'item', h: 'x', o: 0, extra: true })],
    ['JSON with a negative position', envelope({ v: 1, t: 'item', h: 'x', o: -1 })],
    ['the old MCP search cursor', envelope({ v: 1, t: 'search', h: 'x', o: 0 })],
  ])('refuses %s as invalid_cursor, with no echo of the value', (_name, cursor) => {
    const error = failureOf(() => decodeMcpCursor(cursor, ITEM));
    expect(error).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'invalid_cursor' }] });
  });

  it('refuses the cursor of another task as cursor_query_mismatch', () => {
    const mismatch = { kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] };
    expect(failureOf(() => decodeMcpCursor(encodeMcpCursor(ITEM, 1), { ...ITEM, taskId: '019a0000-0000-7000-8000-000000002002' }))).toEqual(mismatch);
  });

  it('refuses the get_item cursor of an old revision (or with no revision) as cursor_stale', () => {
    const error = failureOf(() => decodeMcpCursor(encodeMcpCursor(ITEM, 10), { ...ITEM, revision: 4 }));
    expect(error).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_stale' }] });
    const hash = requestHash('mcp_get_item', { taskId: ITEM.taskId });
    expect(failureOf(() => decodeMcpCursor(envelope({ v: 1, t: 'item', h: hash, o: 0 }), ITEM))).toEqual(error);
  });
});

const HIERARCHY: CursorScope = { kind: 'list_hierarchy', fingerprint: 'a'.repeat(64) };

describe('cursor of a collection cut by size (list_hierarchy, list_actors, list_tags)', () => {
  it('returns the position the cursor stored, for each of the three tools', () => {
    for (const kind of ['list_hierarchy', 'list_actors', 'list_tags'] as const) {
      const scope: CursorScope = { kind, fingerprint: 'b'.repeat(64) };
      expect(decodeMcpCursor(encodeMcpCursor(scope, 25), scope)).toBe(25);
    }
  });

  it('is opaque base64url and does not show the fingerprint of the list', () => {
    expect(encodeMcpCursor(HIERARCHY, 3)).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(encodeMcpCursor(HIERARCHY, 3), 'base64url').toString('utf8')).not.toContain('list_hierarchy_list');
  });

  it('refuses the cursor of another tool, and the one of get_item, as cursor_query_mismatch', () => {
    const mismatch = { kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] };
    expect(failureOf(() => decodeMcpCursor(encodeMcpCursor(HIERARCHY, 1), { kind: 'list_tags', fingerprint: HIERARCHY.fingerprint }))).toEqual(mismatch);
    expect(failureOf(() => decodeMcpCursor(encodeMcpCursor(HIERARCHY, 1), ITEM))).toEqual(mismatch);
    expect(failureOf(() => decodeMcpCursor(encodeMcpCursor(ITEM, 1), HIERARCHY))).toEqual(mismatch);
  });

  it('refuses the cursor of a list that changed (another fingerprint, or none) as cursor_stale', () => {
    const stale = { kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_stale' }] };
    expect(failureOf(() => decodeMcpCursor(encodeMcpCursor(HIERARCHY, 4), { ...HIERARCHY, fingerprint: 'c'.repeat(64) }))).toEqual(stale);
    const hash = requestHash('mcp_list_hierarchy', {});
    expect(failureOf(() => decodeMcpCursor(envelope({ v: 1, t: 'list_hierarchy', h: hash, o: 0 }), HIERARCHY))).toEqual(stale);
  });

  it('refuses a collection cursor with a negative position or an empty fingerprint as invalid_cursor', () => {
    const invalid = { kind: 'validation', issues: [{ path: ['cursor'], code: 'invalid_cursor' }] };
    const hash = requestHash('mcp_list_hierarchy', {});
    expect(failureOf(() => decodeMcpCursor(envelope({ v: 1, t: 'list_hierarchy', h: hash, o: -1, f: 'x' }), HIERARCHY))).toEqual(invalid);
    expect(failureOf(() => decodeMcpCursor(envelope({ v: 1, t: 'list_hierarchy', h: hash, o: 0, f: '' }), HIERARCHY))).toEqual(invalid);
    expect(failureOf(() => decodeMcpCursor(envelope({ v: 1, t: 'list_users', h: hash, o: 0, f: 'x' }), HIERARCHY))).toEqual(invalid);
  });
});

const ATTACHMENT: CursorScope = { kind: 'attachment', fileId: '019a0000-0000-7000-8000-000000009002', generation: 4 };

describe('[mcp:read-attachment-tool] read_attachment cursor', () => {
  it('[mcp:read-attachment-tool] returns the position, is opaque and is bound to the file and to the published generation', () => {
    const cursor = encodeMcpCursor(ATTACHMENT, 4200);
    expect(decodeMcpCursor(cursor, ATTACHMENT)).toBe(4200);
    expect(Buffer.from(cursor, 'base64url').toString('utf8')).not.toContain(ATTACHMENT.fileId);
    expect(failureOf(() => decodeMcpCursor(cursor, { ...ATTACHMENT, fileId: '019a0000-0000-7000-8000-000000009003' }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }],
    });
    expect(failureOf(() => decodeMcpCursor(cursor, { ...ATTACHMENT, generation: 5 }))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_stale' }] });
    expect(failureOf(() => decodeMcpCursor(cursor, ITEM))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
    expect(failureOf(() => decodeMcpCursor(encodeMcpCursor(ITEM, 1), ATTACHMENT))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
    const hash = requestHash('mcp_read_attachment', { fileId: ATTACHMENT.fileId });
    expect(failureOf(() => decodeMcpCursor(envelope({ v: 1, t: 'attachment', h: hash, o: 0 }), ATTACHMENT))).toEqual({
      kind: 'validation',
      issues: [{ path: ['cursor'], code: 'cursor_stale' }],
    });
  });
});
