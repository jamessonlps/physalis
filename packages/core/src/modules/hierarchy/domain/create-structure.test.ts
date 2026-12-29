import { CONTRACT_VERSION, NAME_MAX_LENGTH, type ValidationIssue } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import {
  CREATE_FOLDER_OPERATION,
  CREATE_LIST_OPERATION,
  CREATE_SPACE_OPERATION,
  normalizeCreateFolderInput,
  normalizeCreateListInput,
  normalizeCreateSpaceInput,
} from './create-structure.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { requestHash } from '../../../shared/domain/index.ts';

const SPACE = '019a0000-0000-7000-8000-000000001010';
const FOLDER = '019a0000-0000-7000-8000-000000001020';

const DECOMPOSED = 'Cafe\u0301';
const GROWS_IN_NFC = '\u0958';

function issuesOf(fn: () => unknown): ValidationIssue[] {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainFailure && error.error.kind === 'validation') return error.error.issues;
    throw error;
  }
  throw new Error('should have thrown a validation error');
}

describe('[core:structure-normalization] space, folder and list name', () => {
  it('[core:structure-normalization] trims the edge spaces and puts the name in NFC in the three operations', () => {
    expect(normalizeCreateSpaceInput({ name: `  ${DECOMPOSED}\t` })).toEqual({ name: 'Café' });
    expect(normalizeCreateFolderInput({ spaceId: SPACE, name: `\n${DECOMPOSED} ` })).toEqual({ spaceId: SPACE, parentFolderId: null, name: 'Café' });
    expect(normalizeCreateListInput({ spaceId: SPACE, name: ` ${DECOMPOSED}` })).toEqual({
      spaceId: SPACE,
      folderId: null,
      name: 'Café',
    });
    expect(DECOMPOSED).not.toBe('Café');
    expect(DECOMPOSED.normalize('NFC')).toBe('Café');
  });

  it('[core:structure-normalization] the name has 1 to 200 characters, counted after trimming the edges and NFC', () => {
    for (const run of [
      (name: string) => normalizeCreateSpaceInput({ name }),
      (name: string) => normalizeCreateFolderInput({ spaceId: SPACE, name }),
      (name: string) => normalizeCreateListInput({ spaceId: SPACE, name }),
    ]) {
      expect(run('x'.repeat(NAME_MAX_LENGTH)).name).toHaveLength(NAME_MAX_LENGTH);
      expect(run(` ${'x'.repeat(NAME_MAX_LENGTH)} `).name).toHaveLength(NAME_MAX_LENGTH);
      expect(run('a').name).toBe('a');
      expect(issuesOf(() => run('   '))).toEqual([{ path: ['name'], code: 'too_small' }]);
      expect(issuesOf(() => run(''))).toEqual([{ path: ['name'], code: 'too_small' }]);
      expect(issuesOf(() => run('x'.repeat(NAME_MAX_LENGTH + 1)))).toEqual([{ path: ['name'], code: 'too_big' }]);
      expect(issuesOf(() => run(GROWS_IN_NFC.repeat(NAME_MAX_LENGTH)))).toEqual([{ path: ['name'], code: 'too_big' }]);
      expect(run(GROWS_IN_NFC.repeat(NAME_MAX_LENGTH / 2)).name).toHaveLength(NAME_MAX_LENGTH);
    }
  });

  it('[core:structure-normalization] the NUL character, which Postgres does not store, is refused in name', () => {
    expect(issuesOf(() => normalizeCreateSpaceInput({ name: 'a\u0000b' }))).toEqual([{ path: ['name'], code: 'invalid_character' }]);
    expect(issuesOf(() => normalizeCreateFolderInput({ spaceId: SPACE, name: '\u0000' }))).toEqual([
      { path: ['name'], code: 'invalid_character' },
    ]);
    expect(issuesOf(() => normalizeCreateListInput({ spaceId: SPACE, name: 'list\u0000' }))).toEqual([
      { path: ['name'], code: 'invalid_character' },
    ]);
  });

  it('[core:structure-normalization] ids that are not UUID, a missing name and input that is not an object point to the field', () => {
    expect(issuesOf(() => normalizeCreateFolderInput({ spaceId: 'space', name: 'x' }))).toEqual([
      { path: ['spaceId'], code: 'invalid_format' },
    ]);
    expect(issuesOf(() => normalizeCreateListInput({ spaceId: SPACE, folderId: 'folder', name: 'x' }))).toEqual([
      { path: ['folderId'], code: 'invalid_format' },
    ]);
    expect(issuesOf(() => normalizeCreateSpaceInput({}))).toEqual([{ path: ['name'], code: 'invalid_type' }]);
    expect(issuesOf(() => normalizeCreateSpaceInput(null))).toEqual([{ path: [], code: 'invalid_type' }]);
  });

  it('[core:structure-normalization] a missing folderId and null become null and give the same request and the same hash; unknown fields are discarded', () => {
    const absent = normalizeCreateListInput({ spaceId: SPACE, name: 'Backlog' });
    const nulled = normalizeCreateListInput({ spaceId: SPACE, folderId: null, name: 'Backlog', trace_id: 'abc', extra: 1 });

    expect(absent).toEqual({ spaceId: SPACE, folderId: null, name: 'Backlog' });
    expect(nulled).toEqual(absent);
    expect(Object.keys(nulled).sort()).toEqual(['folderId', 'name', 'spaceId']);
    expect(requestHash(CREATE_LIST_OPERATION, nulled)).toBe(requestHash(CREATE_LIST_OPERATION, absent));
    expect(normalizeCreateListInput({ spaceId: SPACE, folderId: FOLDER, name: 'Backlog' }).folderId).toBe(FOLDER);
  });

  it('[core:structure-normalization] the hash changes with the operation, the name, the parent and the contract version, and not with the way the request is written', () => {
    const base = normalizeCreateListInput({ spaceId: SPACE, name: 'Backlog' });
    const same = normalizeCreateListInput({ name: ' Backlog ', folderId: null, spaceId: SPACE });
    const otherFolder = normalizeCreateListInput({ spaceId: SPACE, folderId: FOLDER, name: 'Backlog' });
    const otherName = normalizeCreateListInput({ spaceId: SPACE, name: 'Roadmap' });

    expect(requestHash(CREATE_LIST_OPERATION, same)).toBe(requestHash(CREATE_LIST_OPERATION, base));
    const hashes = new Set([
      requestHash(CREATE_LIST_OPERATION, base),
      requestHash(CREATE_LIST_OPERATION, otherFolder),
      requestHash(CREATE_LIST_OPERATION, otherName),
      requestHash(CREATE_FOLDER_OPERATION, normalizeCreateFolderInput({ spaceId: SPACE, name: 'Backlog' })),
      requestHash(CREATE_SPACE_OPERATION, normalizeCreateSpaceInput({ name: 'Backlog' })),
      requestHash(CREATE_LIST_OPERATION, base, CONTRACT_VERSION + 1),
    ]);
    expect(hashes.size).toBe(6);
  });

  it('[core:structure-normalization] the operations have the names that idempotency and activity store', () => {
    expect([CREATE_SPACE_OPERATION, CREATE_FOLDER_OPERATION, CREATE_LIST_OPERATION]).toEqual([
      'create_space',
      'create_folder',
      'create_list',
    ]);
  });
});
