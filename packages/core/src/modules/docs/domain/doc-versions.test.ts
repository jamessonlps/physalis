import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  brainMessageIdOf,
  decideVersionWrite,
  docVersionCursor,
  editorWindowOpen,
  headerAuthor,
  normalizeListDocVersionsInput,
  normalizeReadDocVersionInput,
  normalizeRestoreDocVersionInput,
  operationVia,
  selectPrunableVersions,
  type LastVersion,
  type PruneCandidate,
} from './doc-versions.ts';

const MARK = '[core:doc-version-rules]';
const NOW = new Date('2026-11-30T12:00:00.000Z');
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
const daysAgo = (days: number, hours = 0) => new Date(NOW.getTime() - days * 86_400_000 - hours * 3_600_000);
const DOC = '019a0000-0000-7000-8000-0000000000d1';
const VERSION = '019a0000-0000-7000-8000-0000000000d2';
const MESSAGE = '019a0000-0000-7000-8000-0000000000d3';

function last(fields: Partial<LastVersion> = {}): LastVersion {
  return { id: 'v1', seq: 3, via: 'editor', createdAt: minutesAgo(2), contentHash: 'old', ...fields };
}
const operation = { via: 'mcp' as const, operationId: 'op', actorId: 'agent' };

describe(`${MARK} when a write becomes a version`, () => {
  it(`${MARK} a doc without versions: nothing without authors, an editor version with them, the operation's with one`, () => {
    expect(decideVersionWrite({ last: null, operation: null, authors: [], contentHash: 'h', now: NOW })).toEqual({ kind: 'none' });
    expect(decideVersionWrite({ last: null, operation: null, authors: ['p'], contentHash: 'h', now: NOW })).toEqual({ kind: 'insert', via: 'editor', operation: null });
    expect(decideVersionWrite({ last: null, operation, authors: [], contentHash: 'h', now: NOW })).toEqual({ kind: 'insert', via: 'mcp', operation });
  });

  it(`${MARK} the same content as the last version writes nothing, with or without an operation`, () => {
    expect(decideVersionWrite({ last: last(), operation: null, authors: ['p'], contentHash: 'old', now: NOW })).toEqual({ kind: 'none' });
    expect(decideVersionWrite({ last: last({ via: 'mcp' }), operation, authors: [], contentHash: 'old', now: NOW })).toEqual({ kind: 'none' });
  });

  it(`${MARK} the open editor version absorbs (with or without authors); a closed one or another via opens a new editor version`, () => {
    expect(decideVersionWrite({ last: last(), operation: null, authors: ['p'], contentHash: 'new', now: NOW })).toEqual({ kind: 'absorb', version: last() });
    expect(decideVersionWrite({ last: last(), operation: null, authors: [], contentHash: 'new', now: NOW })).toEqual({ kind: 'absorb', version: last() });
    expect(decideVersionWrite({ last: last({ createdAt: minutesAgo(10) }), operation: null, authors: ['p'], contentHash: 'new', now: NOW })).toEqual({
      kind: 'insert',
      via: 'editor',
      operation: null,
    });
    for (const via of ['baseline', 'mcp', 'brain', 'restore', 'undo'] as const) {
      expect(decideVersionWrite({ last: last({ via }), operation: null, authors: [], contentHash: 'new', now: NOW })).toEqual({ kind: 'insert', via: 'editor', operation: null });
    }
  });

  it(`${MARK} an operation always inserts its own version, closing the editor window`, () => {
    for (const via of ['mcp', 'brain', 'restore', 'undo'] as const) {
      const op = { ...operation, via };
      expect(decideVersionWrite({ last: last(), operation: op, authors: ['p'], contentHash: 'new', now: NOW })).toEqual({ kind: 'insert', via, operation: op });
    }
  });

  it(`${MARK} the editor window is ten minutes by the clock given`, () => {
    expect(editorWindowOpen(minutesAgo(9.99), NOW)).toBe(true);
    expect(editorWindowOpen(minutesAgo(10), NOW)).toBe(false);
  });

  it(`${MARK} the via of an operation, in order: restore, undo, a session, the Brain`, () => {
    expect(operationVia({ kind: 'restore', sessionId: 's', actorSystemKey: 'brain' })).toBe('restore');
    expect(operationVia({ kind: 'undo', sessionId: 's', actorSystemKey: null })).toBe('undo');
    expect(operationVia({ kind: 'edit', sessionId: 's', actorSystemKey: 'brain' })).toBe('mcp');
    expect(operationVia({ kind: 'edit', sessionId: null, actorSystemKey: 'brain' })).toBe('brain');
    expect(operationVia({ kind: 'append', sessionId: null, actorSystemKey: null })).toBe('mcp');
  });

  it(`${MARK} the header author: the operation's actor, else the smallest author id, else none`, () => {
    expect(headerAuthor({ operationActorId: 'agent', authors: ['a'] })).toBe('agent');
    expect(headerAuthor({ operationActorId: null, authors: ['c', 'a', 'b'] })).toBe('a');
    expect(headerAuthor({ operationActorId: null, authors: [] })).toBeNull();
  });

  it(`${MARK} the Brain message comes from the operation key, and a key in another shape has none`, () => {
    expect(brainMessageIdOf(`${MESSAGE}:2`)).toBe(MESSAGE);
    expect(brainMessageIdOf(`${MESSAGE}:0`)).toBeNull();
    expect(brainMessageIdOf(`${MESSAGE}:2:3`)).toBeNull();
    expect(brainMessageIdOf(MESSAGE)).toBeNull();
    expect(brainMessageIdOf('not-a-uuid:1')).toBeNull();
  });
});

describe(`${MARK} the selection of the daily prune`, () => {
  const editor = (seq: number, createdAt: Date, fields: Partial<PruneCandidate> = {}): PruneCandidate => ({ id: `v${String(seq)}`, seq, via: 'editor', createdAt, protected: false, ...fields });

  it(`${MARK} of the old editor versions, only the last of each UTC day stays; the recent ones all stay`, () => {
    const versions = [
      editor(1, daysAgo(40, 3)),
      editor(2, daysAgo(40, 2)),
      editor(3, daysAgo(40, 1)),
      editor(4, daysAgo(35)),
      editor(5, daysAgo(2)),
      editor(6, daysAgo(2)),
      editor(7, daysAgo(1)),
    ];
    expect(selectPrunableVersions(versions, NOW)).toEqual(['v1', 'v2']);
  });

  it(`${MARK} the 30-day border is strict`, () => {
    const border = new Date(NOW.getTime() - 30 * 86_400_000);
    expect(selectPrunableVersions([editor(1, border), editor(2, border), editor(3, NOW)], NOW)).toEqual([]);
    const past = new Date(border.getTime() - 1);
    expect(selectPrunableVersions([editor(1, past), editor(2, past), editor(3, NOW)], NOW)).toEqual(['v1']);
  });

  it(`${MARK} never leave: the last version, the baseline, the ones with an operation, the one right before them and the protected ones`, () => {
    const old = daysAgo(40);
    expect(selectPrunableVersions([editor(1, old), editor(2, old)], NOW)).toEqual(['v1']);
    expect(selectPrunableVersions([editor(1, old, { via: 'baseline' }), editor(2, old), editor(3, NOW)], NOW)).toEqual([]);
    for (const via of ['mcp', 'brain', 'restore', 'undo'] as const) {
      expect(selectPrunableVersions([editor(1, old), editor(2, old, { via }), editor(3, old), editor(4, NOW)], NOW)).toEqual([]);
    }
    expect(selectPrunableVersions([editor(1, old), editor(2, old, { protected: true }), editor(3, old), editor(4, NOW)], NOW)).toEqual(['v1']);
    expect(selectPrunableVersions([], NOW)).toEqual([]);
  });

  it(`${MARK} the order of the input does not matter: the seq does`, () => {
    const old = daysAgo(40);
    expect(selectPrunableVersions([editor(3, NOW), editor(2, old), editor(1, old)], NOW)).toEqual(['v1']);
  });
});

describe(`${MARK} the normalization of the reads and the restore`, () => {
  it(`${MARK} the list takes the doc and the cursor tied to it; another doc's cursor is refused`, () => {
    const first = normalizeListDocVersionsInput('DOC-3', {});
    expect(first.afterSeq).toBeNull();
    const cursor = docVersionCursor(first.queryHash, 12);
    expect(normalizeListDocVersionsInput('doc-3', { cursor }).afterSeq).toBe(12);
    expect(() => normalizeListDocVersionsInput('DOC-4', { cursor })).toThrow(DomainFailure);
    expect(() => normalizeListDocVersionsInput('DOC-3', { cursor: 'x' })).toThrow(DomainFailure);
    expect(normalizeListDocVersionsInput(DOC, {}).queryHash).not.toBe(first.queryHash);
  });

  it(`${MARK} the read takes a version id and the comparison; the restore keeps the passages or null`, () => {
    expect(normalizeReadDocVersionInput(DOC, VERSION, {})).toMatchObject({ versionId: VERSION, compare: 'previous' });
    expect(() => normalizeReadDocVersionInput(DOC, 'x', {})).toThrow(DomainFailure);
    expect(normalizeRestoreDocVersionInput(DOC, VERSION, { baseVersionId: VERSION }).request).toEqual({ doc: DOC, versionId: VERSION, baseVersionId: VERSION, hunks: null });
    expect(normalizeRestoreDocVersionInput('doc-9', VERSION, { baseVersionId: VERSION, hunks: ['c:0123456789abcdef'] }).request).toMatchObject({
      doc: 'DOC-9',
      hunks: ['c:0123456789abcdef'],
    });
    expect(() => normalizeRestoreDocVersionInput(DOC, 'x', { baseVersionId: VERSION })).toThrow(DomainFailure);
    expect(() => normalizeRestoreDocVersionInput(DOC, VERSION, { baseVersionId: VERSION, hunks: ['p:0123456789abcdef'] })).toThrow(DomainFailure);
  });
});
