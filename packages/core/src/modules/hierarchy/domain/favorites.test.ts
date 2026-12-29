import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { normalizeFavoriteTarget } from './favorites.ts';
import { requestHash } from '../../../shared/domain/index.ts';

const ID = '019a0000-0000-7000-8000-000000002001';

function issuesOf(target: unknown): unknown {
  try {
    normalizeFavoriteTarget(target);
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
  }
  throw new Error('should refuse');
}

describe('normalizeFavoriteTarget', () => {
  it('[core:favorite-input] a list id that is not a UUID is validation on the id path; a task that is neither an id nor a ref, invalid_locator on task', () => {
    expect(issuesOf({ kind: 'list', id: 'not-a-uuid' })).toMatchObject({ kind: 'validation', issues: [{ path: ['id'] }] });
    expect(issuesOf({ kind: 'task', id: '' })).toMatchObject({ kind: 'validation', issues: [{ path: ['task'], code: 'invalid_locator' }] });
    expect(issuesOf({ kind: 'task' })).toMatchObject({ kind: 'validation' });
  });

  it('[core:favorite-input] an unknown or missing type and a target that is not an object are validation', () => {
    expect(issuesOf({ kind: 'doc', id: ID })).toMatchObject({ kind: 'validation', issues: [{ path: ['kind'] }] });
    expect(issuesOf({ id: ID })).toMatchObject({ kind: 'validation', issues: [{ path: ['kind'] }] });
    expect(issuesOf(null)).toMatchObject({ kind: 'validation' });
    expect(issuesOf('list')).toMatchObject({ kind: 'validation' });
  });

  it('[core:favorite-input] the same request gives the same shape and the same hash, however it comes, and an extra field is discarded', () => {
    const a = normalizeFavoriteTarget({ kind: 'task', id: ID });
    const b = normalizeFavoriteTarget({ id: ID, extra: 'x', kind: 'task' });
    expect(a).toEqual({ kind: 'task', id: ID });
    expect(b).toEqual(a);
    expect(requestHash('set_favorite', a)).toBe(requestHash('set_favorite', b));
    expect(normalizeFavoriteTarget({ kind: 'list', id: ID })).toEqual({ kind: 'list', id: ID });
    expect(requestHash('set_favorite', normalizeFavoriteTarget({ kind: 'list', id: ID }))).not.toBe(requestHash('set_favorite', a));
    expect(requestHash('unset_favorite', a)).not.toBe(requestHash('set_favorite', a));
  });
});
