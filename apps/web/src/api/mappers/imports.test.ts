import { it, expect, describe } from 'vitest';
import { HierarchyOutput, GetLatestImportOutput } from '@physalis/contracts';

import { toObsidianImport } from './imports';

const IMPORT = '00000000-0000-4000-8000-0000000000f1';
const SESSION = '00000000-0000-4000-8000-0000000000f2';
const AGENT = '00000000-0000-4000-8000-0000000000f3';
const N1 = '00000000-0000-4000-8000-000000000e01';
const N2 = '00000000-0000-4000-8000-000000000e02';
const N3 = '00000000-0000-4000-8000-000000000e03';
const N4 = '00000000-0000-4000-8000-000000000e04';
const LINK1 = '00000000-0000-4000-8000-000000000a01';
const LINK2 = '00000000-0000-4000-8000-000000000a02';
const SPACE = '00000000-0000-4000-8000-0000000000a1';
const FOLDER = '00000000-0000-4000-8000-0000000000b1';
const LIST_IN_FOLDER = '00000000-0000-4000-8000-0000000000c1';
const LIST_IN_SPACE = '00000000-0000-4000-8000-0000000000c2';
const GONE = '00000000-0000-4000-8000-0000000000e9';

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

describe('[web-api:import-adapter] the Obsidian import on the API', () => {

  it('[web-api:import-adapter] the imported note carries the ref as target and the location path; the one that failed carries the code error and no target', () => {
    const result = toObsidianImport(
      jobOf([
        note(N1, { tags: ['obsidian', 'brain'], unresolvedLinkCount: 2, location: { kind: 'list', id: LIST_IN_FOLDER } }),
        note(N2, { kind: 'task', targetRef: 'TASK-12', location: { kind: 'list', id: LIST_IN_SPACE } }),
        failedNote(N3, { errorCode: 'doc_too_large', tags: ['x'] }),
      ]),
      HIERARCHY,
    );

    expect(result.notes).toEqual([
      { id: N1, title: 'Note 01', vaultPath: 'Folder/01.md', kind: 'doc', status: 'imported', targetId: 'DOC-1', location: 'Personal › Home › Renovation', tags: ['obsidian', 'brain'], unresolvedLinks: 2, error: null },
      { id: N2, title: 'Note 02', vaultPath: 'Folder/02.md', kind: 'task', status: 'imported', targetId: 'TASK-12', location: 'Personal › Loose', tags: [], unresolvedLinks: 0, error: null },
      { id: N3, title: 'Note 03', vaultPath: 'Folder/03.md', kind: 'doc', status: 'failed', targetId: null, location: null, tags: ['x'], unresolvedLinks: 0, error: 'The note is over the 1 MB limit per doc.' },
    ]);
  });

  it('[web-api:import-adapter] the requested location of the failed note appears in the same format; what disappeared from the hierarchy has no location', () => {
    const result = toObsidianImport(
      jobOf([
        failedNote(N1, { location: { kind: 'folder', id: FOLDER } }),
        failedNote(N2, { location: { kind: 'space', id: SPACE } }),
        failedNote(N3, { location: { kind: 'list', id: GONE } }),
        failedNote(N4),
      ]),
      HIERARCHY,
    );
    expect(result.notes.map((entry) => entry.location)).toEqual(['Personal › Home', 'Personal', null, null]);
  });

  it('[web-api:import-adapter] the job becomes the ObsidianImport: session by name, agent of type agent, dates and total, and the link suggestion is always null', () => {
    const job = jobOf(
      [note(N1, { title: 'Plan', vaultPath: 'Projects/Plan.md', unresolvedLinkCount: 1 }), note(N2)],
      { finishedAt: '2026-11-19T12:05:00.000Z', total: 5 },
      [{ id: LINK1, target: 'v1 plan', fromNoteId: N1 }],
    );

    const result = toObsidianImport(job, HIERARCHY);

    expect(result).toMatchObject({
      vault: 'Vault',
      session: 'Obsidian import',
      agent: { id: AGENT, name: 'Claude Code', kind: 'agent' },
      startedAt: '2026-11-19T12:00:00.000Z',
      finishedAt: '2026-11-19T12:05:00.000Z',
      total: 5,
    });
    expect(result.unresolvedLinks).toEqual([{ id: LINK1, target: 'v1 plan', fromTitle: 'Plan', fromPath: 'Projects/Plan.md', suggestion: null }]);
  });

  it('[web-api:import-adapter] the link whose note is not in the job is discarded, and the open job keeps finishedAt null', () => {
    const job = jobOf([note(N1)], {}, [
      { id: LINK1, target: 'A', fromNoteId: N1 },
      { id: LINK2, target: 'B', fromNoteId: N4 },
    ]);

    const result = toObsidianImport(job, HIERARCHY);

    expect(result.unresolvedLinks.map((link) => link.id)).toEqual([LINK1]);
    expect(result.finishedAt).toBeNull();
  });

  it('[web-api:import-adapter] the note that failed without a code (old row) shows the sentence for other', () => {
    const job = jobOf([failedNote(N1)]);
    const legacy = { ...job, notes: job.notes.map((entry) => ({ ...entry, errorCode: null })) };
    expect(toObsidianImport(legacy, HIERARCHY).notes[0]?.error).toBe('The note was not imported.');
  });
});

describe('the note location uses the presenter path', () => {
  it('[web-api:activity-presenter] the requested location becomes "Space › Folder › List", the space alone stays only the space, and what disappeared has no location', () => {
    const result = toObsidianImport(
      jobOf([
        failedNote(N1, { location: { kind: 'list', id: LIST_IN_FOLDER } }),
        failedNote(N2, { location: { kind: 'space', id: SPACE } }),
        failedNote(N3, { location: { kind: 'list', id: GONE } }),
      ]),
      HIERARCHY,
    );

    expect(result.notes.map((entry) => entry.location)).toEqual(['Personal › Home › Renovation', 'Personal', null]);
  });
});
