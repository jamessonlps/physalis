import { DOC_OPERATIONS, DocLocation } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DomainFailure, requestHash } from '../../../shared/domain/index.ts';
import { MOVE_DOC_OPERATION, normalizeAgentMoveDocInput, normalizeMoveDocInput, sameDocLocation } from './doc-move.ts';

const id = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;

describe('[core:move-structure-rules] the pure rules of moving a doc', () => {
  it('[core:move-structure-rules] MOVE_DOC_OPERATION is the value of DOC_OPERATIONS', () => {
    expect(MOVE_DOC_OPERATION).toBe('move_doc');
    expect(DOC_OPERATIONS).toContain(MOVE_DOC_OPERATION);
  });

  it('[core:move-structure-rules] the request takes the doc by id or by ref, and an absent and a null policy change hash the same', () => {
    const input = { location: { kind: 'folder', id: id(1) }, beforeDocId: id(2), afterDocId: null };
    const byRef = normalizeMoveDocInput('doc-7', input);
    expect(byRef).toEqual({ locator: { by: 'ref', ref: 'DOC-7' }, ...input, aiPolicyChange: null });
    expect(normalizeMoveDocInput(id(5), input).locator).toEqual({ by: 'id', id: id(5) });
    expect(requestHash(MOVE_DOC_OPERATION, byRef)).toBe(requestHash(MOVE_DOC_OPERATION, normalizeMoveDocInput('DOC-7', { ...input, aiPolicyChange: null })));
    expect(normalizeMoveDocInput('DOC-7', { ...input, aiPolicyChange: { from: 'allowed', to: 'local_only' } }).aiPolicyChange).toEqual({ from: 'allowed', to: 'local_only' });
    expect(() => normalizeMoveDocInput(3, input)).toThrow(DomainFailure);
  });

  it('[core:move-doc-neighbors-by-ref] the agent\'s request takes each neighbor as an id or a ref, as it came, and an absent one as null', () => {
    const location = { kind: 'folder', id: id(1) };
    expect(normalizeAgentMoveDocInput('DOC-7', { location, beforeDocId: 'DOC-8', afterDocId: id(3) })).toEqual({
      locator: { by: 'ref', ref: 'DOC-7' },
      location,
      beforeDocId: 'DOC-8',
      afterDocId: id(3),
      aiPolicyChange: null,
    });
    expect(normalizeAgentMoveDocInput('DOC-7', { location })).toMatchObject({ beforeDocId: null, afterDocId: null });
    const byId = normalizeAgentMoveDocInput(id(5), { location, beforeDocId: id(2) });
    expect(requestHash(MOVE_DOC_OPERATION, byId)).not.toBe(requestHash(MOVE_DOC_OPERATION, normalizeAgentMoveDocInput(id(5), { location, beforeDocId: 'DOC-2' })));
    for (const beforeDocId of ['DOC-0', 'doc-2', 'TASK-2']) expect(() => normalizeAgentMoveDocInput('DOC-7', { location, beforeDocId })).toThrow(DomainFailure);
  });

  it('[core:move-structure-rules] two places are the same with the same kind and id', () => {
    const place = (kind: 'space' | 'folder' | 'list', n: number) => DocLocation.parse({ kind, id: id(n) });
    expect(sameDocLocation(place('list', 1), place('list', 1))).toBe(true);
    expect(sameDocLocation(place('list', 1), place('folder', 1))).toBe(false);
    expect(sameDocLocation(place('list', 1), place('list', 2))).toBe(false);
  });
});
