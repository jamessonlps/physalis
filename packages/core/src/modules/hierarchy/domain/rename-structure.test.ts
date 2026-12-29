import { CONTRACT_VERSION, NAME_MAX_LENGTH, type ValidationIssue } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  normalizeRenameFolderInput,
  normalizeRenameListInput,
  normalizeRenameSpaceInput,
  RENAME_FOLDER_OPERATION,
  RENAME_LIST_OPERATION,
  RENAME_SPACE_OPERATION,
} from './rename-structure.ts';
import { requestHash } from '../../../shared/domain/index.ts';

const SPACE = '019a0000-0000-7000-8000-000000001010';
const FOLDER = '019a0000-0000-7000-8000-000000001020';
const LIST = '019a0000-0000-7000-8000-000000001030';

const DECOMPOSED = 'Café';
const GROWS_IN_NFC = 'क़';

function issuesOf(fn: () => unknown): ValidationIssue[] {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainFailure && error.error.kind === 'validation') return error.error.issues;
    throw error;
  }
  throw new Error('should have thrown a validation error');
}

const RENAMES = [
  (name: string) => normalizeRenameSpaceInput(SPACE, { name }),
  (name: string) => normalizeRenameFolderInput(FOLDER, { name }),
  (name: string) => normalizeRenameListInput(LIST, { name }),
];

describe('[core:structure-normalization] renaming space, folder and list', () => {
  it('[core:structure-normalization] returns the node id and the name without the edge spaces and in NFC, in the three operations', () => {
    expect(normalizeRenameSpaceInput(SPACE, { name: `  ${DECOMPOSED}\t` })).toEqual({ spaceId: SPACE, name: 'Café' });
    expect(normalizeRenameFolderInput(FOLDER, { name: `\n${DECOMPOSED} ` })).toEqual({ folderId: FOLDER, name: 'Café' });
    expect(normalizeRenameListInput(LIST, { name: ` ${DECOMPOSED}` })).toEqual({ listId: LIST, name: 'Café' });
  });

  it('[core:structure-normalization] the name has 1 to 200 characters after trimming the edges and NFC, as on creation', () => {
    for (const run of RENAMES) {
      expect(run('x'.repeat(NAME_MAX_LENGTH)).name).toHaveLength(NAME_MAX_LENGTH);
      expect(run(GROWS_IN_NFC.repeat(NAME_MAX_LENGTH / 2)).name).toHaveLength(NAME_MAX_LENGTH);
      expect(issuesOf(() => run('   '))).toEqual([{ path: ['name'], code: 'too_small' }]);
      expect(issuesOf(() => run('x'.repeat(NAME_MAX_LENGTH + 1)))).toEqual([{ path: ['name'], code: 'too_big' }]);
      expect(issuesOf(() => run(GROWS_IN_NFC.repeat(NAME_MAX_LENGTH)))).toEqual([{ path: ['name'], code: 'too_big' }]);
    }
  });

  it('[core:structure-normalization] the NUL character is refused in name, and the request without a name or that is not an object points to the field', () => {
    for (const run of RENAMES) expect(issuesOf(() => run('a\u0000b'))).toEqual([{ path: ['name'], code: 'invalid_character' }]);
    expect(issuesOf(() => normalizeRenameSpaceInput(SPACE, {}))).toEqual([{ path: ['name'], code: 'invalid_type' }]);
    expect(issuesOf(() => normalizeRenameListInput(LIST, null))).toEqual([{ path: [], code: 'invalid_type' }]);
  });

  it('[core:structure-normalization] an id that is not a UUID points to spaceId, folderId or listId', () => {
    expect(issuesOf(() => normalizeRenameSpaceInput('space', { name: 'x' }))).toEqual([{ path: ['spaceId'], code: 'invalid_format' }]);
    expect(issuesOf(() => normalizeRenameFolderInput('folder', { name: 'x' }))).toEqual([{ path: ['folderId'], code: 'invalid_format' }]);
    expect(issuesOf(() => normalizeRenameListInput(undefined, { name: 'x' }))).toEqual([{ path: ['listId'], code: 'invalid_type' }]);
  });

  it('[core:structure-normalization] unknown fields are discarded, and the hash changes with the operation, the id and the name, and not with the way the request is written', () => {
    const base = normalizeRenameSpaceInput(SPACE, { name: 'Product' });
    const same = normalizeRenameSpaceInput(SPACE, { name: ' Product ', spaceId: 'other', trace_id: 'abc' });

    expect(same).toEqual(base);
    expect(requestHash(RENAME_SPACE_OPERATION, same)).toBe(requestHash(RENAME_SPACE_OPERATION, base));
    const hashes = new Set([
      requestHash(RENAME_SPACE_OPERATION, base),
      requestHash(RENAME_SPACE_OPERATION, normalizeRenameSpaceInput(FOLDER, { name: 'Product' })),
      requestHash(RENAME_SPACE_OPERATION, normalizeRenameSpaceInput(SPACE, { name: 'Another' })),
      requestHash(RENAME_FOLDER_OPERATION, normalizeRenameFolderInput(SPACE, { name: 'Product' })),
      requestHash(RENAME_LIST_OPERATION, normalizeRenameListInput(SPACE, { name: 'Product' })),
      requestHash(RENAME_SPACE_OPERATION, base, CONTRACT_VERSION + 1),
    ]);
    expect(hashes.size).toBe(6);
  });

  it('[core:structure-normalization] the operations have the names that idempotency and activity store', () => {
    expect([RENAME_SPACE_OPERATION, RENAME_FOLDER_OPERATION, RENAME_LIST_OPERATION]).toEqual(['rename_space', 'rename_folder', 'rename_list']);
  });
});
