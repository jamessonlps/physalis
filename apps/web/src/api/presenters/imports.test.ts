import { it, expect, describe } from 'vitest';
import { IMPORT_ERROR_CODES, HierarchyOutput, GetLatestImportOutput } from '@physalis/contracts';

import { toObsidianImport } from '../mappers/imports';
import { IMPORT_ERROR_TEXT, summarizeRetryAll, partialRetryTitle } from './imports';

const IMPORT = '00000000-0000-4000-8000-0000000000f1';
const SESSION = '00000000-0000-4000-8000-0000000000f2';
const AGENT = '00000000-0000-4000-8000-0000000000f3';
const N1 = '00000000-0000-4000-8000-000000000e01';
const N2 = '00000000-0000-4000-8000-000000000e02';
const SPACE = '00000000-0000-4000-8000-0000000000a1';
const FOLDER = '00000000-0000-4000-8000-0000000000b1';
const LIST_IN_FOLDER = '00000000-0000-4000-8000-0000000000c1';
const LIST_IN_SPACE = '00000000-0000-4000-8000-0000000000c2';

const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: SPACE,
      name: 'Personal',
      folders: [{ id: FOLDER, name: 'Home', folders: [], lists: [{ id: LIST_IN_FOLDER, name: 'Renovation', openCount: 0, statuses: [], docs: [] }], docs: [] }],
      lists: [{ id: LIST_IN_SPACE, name: 'Loose', openCount: 0, statuses: [], docs: [] }],
      docs: [],
    },
  ],
});

const note = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  title: `Note ${id.slice(-2)}`,
  vaultPath: `Folder/${id.slice(-2)}.md`,
  kind: 'doc',
  status: 'imported',
  targetRef: 'DOC-1',
  location: { kind: 'space', id: SPACE },
  tags: [],
  unresolvedLinkCount: 0,
  errorCode: null,
  attempts: 0,
  ...overrides,
});

const failedNote = (id: string, overrides: Record<string, unknown> = {}) =>
  note(id, { status: 'failed', targetRef: null, location: null, errorCode: 'doc_too_large', ...overrides });

function output(notes: Record<string, unknown>[], overrides: Record<string, unknown> = {}, links: Record<string, unknown>[] = []) {
  return GetLatestImportOutput.parse({
    job: {
      id: IMPORT,
      vault: 'Vault',
      sessionId: SESSION,
      sessionName: 'Obsidian import',
      agent: { id: AGENT, name: 'Claude Code' },
      startedAt: '2026-11-19T12:00:00.000Z',
      finishedAt: null,
      total: notes.length,
      notes,
      unresolvedLinks: links,
      ...overrides,
    },
  });
}

function jobOf(notes: Record<string, unknown>[], overrides: Record<string, unknown> = {}, links: Record<string, unknown>[] = []) {
  const { job } = output(notes, overrides, links);
  if (job === null) throw new Error('the job should exist');
  return job;
}

describe('[web-api:import-adapter] the Obsidian import in the API', () => {

  it('[web-api:import-adapter] each error code has its own fixed sentence, never server text, and the table covers all the codes', () => {
    expect(Object.keys(IMPORT_ERROR_TEXT).sort()).toEqual([...IMPORT_ERROR_CODES].sort());
    expect(IMPORT_ERROR_TEXT).toEqual({
      doc_too_large: 'The note is over the 1 MB limit per doc.',
      description_too_large: 'The description is over the limit of 50,000 characters.',
      invalid_frontmatter: 'The frontmatter is not valid YAML.',
      unreadable: "The note couldn't be read.",
      location_not_found: 'The destination no longer exists.',
      invalid_note: 'The note has a value that Physalis does not accept.',
      quota_exhausted: 'The old session limit ran out before this note.',
      retry_failed: "Couldn't import the note right now.",
      other: 'The note was not imported.',
    });
    const notes = IMPORT_ERROR_CODES.map((code, index) => failedNote(`00000000-0000-4000-8000-0000000001${String(index).padStart(2, '0')}`, { errorCode: code }));
    const result = toObsidianImport(jobOf(notes), HIERARCHY);
    expect(result.notes.map((entry) => entry.error)).toEqual(IMPORT_ERROR_CODES.map((code) => IMPORT_ERROR_TEXT[code]));
  });
});

describe('summarizeRetryAll', () => {
  it('[web-api:import-retry] the refused request (null result) is never a success: the notes that failed in the last read stay failed, and at least one', () => {
    expect(summarizeRetryAll(null, 3)).toEqual({ imported: 0, failed: 3 });
    expect(summarizeRetryAll(null, 0)).toEqual({ imported: 0, failed: 1 });
  });

  it('[web-api:import-retry] with no failed note to ask for, it is not a success either (zero imported, at least one failed); with a request made, it counts the ones that went in and the ones that stay failed', () => {
    expect(summarizeRetryAll({ imported: [], asked: 0 }, 0)).toEqual({ imported: 0, failed: 1 });
    expect(summarizeRetryAll({ imported: [N2], asked: 3 }, 3)).toEqual({ imported: 1, failed: 2 });
    expect(summarizeRetryAll({ imported: [N1, N2], asked: 2 }, 2)).toEqual({ imported: 2, failed: 0 });
  });
});

describe('partialRetryTitle', () => {
  it('[web-api:e2e-finding-partial-retry-notice] the notice title agrees with the count: "1 imported" in the singular and "2 imported" in the plural, always with the ones that stay failed', () => {
    expect(partialRetryTitle(1, 2)).toBe('1 imported, 2 still failing');
    expect(partialRetryTitle(2, 1)).toBe('2 imported, 1 still failing');
  });
});
