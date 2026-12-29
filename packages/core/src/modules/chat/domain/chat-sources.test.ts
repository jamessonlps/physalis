import { CHAT_CONTEXT_ITEM_CHARS_MAX, CHAT_EXCERPT_MAX, CHAT_TASK_DESCRIPTION_MAX, type Locale } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import {
  brazilianDate,
  englishDate,
  chunkBody,
  contextItemOf,
  cut,
  docReadingIsWhole,
  docSource,
  excerptOf,
  FILE_PENDING_NOTE,
  fileSource,
  listSource,
  pickFileChunks,
  placePath,
  referencesLine,
  taskSource,
  type FileSourceRow,
  type TaskSourceRow,
} from './chat-sources.ts';

const ID = '01a1f3b4-ad97-74f9-821d-571bf6b4b7a1';
const SPACE = '01a1f3b4-ad97-74f9-821d-571bf6b4b7a2';

const TASK: TaskSourceRow = {
  id: ID,
  ref: 'TASK-7',
  title: 'Contract',
  revision: 3,
  description: '**Sign** by Friday.',
  statusName: 'In progress',
  statusGroup: 'active',
  priority: 'urgent',
  assigneeName: 'Ana',
  dueDate: '2026-10-27',
  spaceId: SPACE,
  path: 'Work › Projects',
  localOnly: false,
  attachments: [{ ref: 'FILE-2', name: 'contract.pdf' }],
  references: [],
};

const FILE: FileSourceRow = {
  id: ID,
  ref: 'FILE-2',
  title: 'contract.pdf',
  revision: 1,
  mimeType: 'application/pdf',
  ownerRef: 'TASK-7',
  spaceIds: [SPACE],
  localOnly: true,
  chunks: [],
};

describe('chat sources as text', () => {
  it('[core:chat-rules] formats dates, excerpts, cuts and paths', () => {
    expect(brazilianDate('2026-10-27')).toBe('27/10/2026');
    expect(englishDate('2026-10-27')).toBe('Oct 27, 2026');
    expect(englishDate('2027-01-01')).toBe('Jan 1, 2027');
    expect(excerptOf('# Title\n\n**bold**   and   _italic_')).toBe('Title bold and italic');
    expect(excerptOf('x'.repeat(CHAT_EXCERPT_MAX + 10))).toHaveLength(CHAT_EXCERPT_MAX);
    expect(cut('brief', 10)).toBe('brief');
    expect(cut('far too long', 5)).toBe('far …');
    expect(placePath(['Space', null, 'List'])).toBe('Space › List');
    expect(placePath(['Work', 'Clients', 'Active', 'Acme', null])).toBe('Work › Clients › Active › Acme');
    expect(chunkBody('Header\n\n body ')).toBe('body');
    expect(chunkBody('header only')).toBe('');
  });

  it('[core:chat-rules] the task carries fields, a cut description and attachments; the summary carries only the fields and the excerpt', () => {
    const full = taskSource(TASK, 'full');
    expect(full.body).toBe('Status: In progress · Priority: urgent · Assignee: Ana · Due date: Oct 27, 2026\n\nDescription:\n**Sign** by Friday.\n\nAttachments: FILE-2 (contract.pdf)');
    expect(full).toMatchObject({ kind: 'task', ref: 'TASK-7', excerpt: 'Sign by Friday.', citable: true, mentions: ['FILE-2'], spaceIds: [SPACE], where: 'Work › Projects' });
    expect(full.task).toEqual({ ref: 'TASK-7', title: 'Contract', statusName: 'In progress', statusGroup: 'active', priority: 'urgent', assigneeName: 'Ana', dueDate: '2026-10-27' });

    const bare = taskSource({ ...TASK, description: '  ', priority: null, assigneeName: null, dueDate: null, attachments: [] }, 'full');
    expect(bare.body).toBe('Status: In progress · Assignee: nobody');
    expect(bare.excerpt).toBe('Contract');
    const long = taskSource({ ...TASK, description: 'd'.repeat(CHAT_TASK_DESCRIPTION_MAX + 50) }, 'full');
    expect(long.body).toContain(`${'d'.repeat(CHAT_TASK_DESCRIPTION_MAX - 1)}…`);
    expect(taskSource(TASK, 'brief').body).toBe('Status: In progress · Priority: urgent · Assignee: Ana · Due date: Oct 27, 2026\n\nSign by Friday.');
  });

  it('[core:chat-rules] the doc carries the whole text (cut) and the attachments; the summary, the excerpt', () => {
    const row = { id: ID, ref: 'DOC-3', title: 'Minutes', revision: 2, projection: '# Minutes\n\nWe decided.', spaceId: SPACE, path: 'Work', localOnly: false, attachments: [], references: [] };
    expect(docSource(row, 'full')).toMatchObject({ kind: 'doc', body: '# Minutes\n\nWe decided.', excerpt: 'Minutes We decided.', task: null });
    expect(docSource(row, 'brief').body).toBe('Minutes We decided.');
    expect(docSource({ ...row, projection: '' }, 'brief').excerpt).toBe('Minutes');
    const big = docSource({ ...row, projection: 'p'.repeat(CHAT_CONTEXT_ITEM_CHARS_MAX), attachments: [{ ref: 'FILE-9', name: 'a.pdf' }] }, 'full');
    expect(big.body.length).toBeLessThanOrEqual(CHAT_CONTEXT_ITEM_CHARS_MAX);
    expect(big.body.endsWith('Attachments: FILE-9 (a.pdf)')).toBe(true);
    expect(big.mentions).toEqual(['FILE-9']);
  });

  it('[core:chat-rules] the reading of a doc is whole only when its text fits next to the attachments line, the same cut as docSource', () => {
    const files = [{ ref: 'FILE-9', name: 'a.pdf' }];
    const room = CHAT_CONTEXT_ITEM_CHARS_MAX - 'Attachments: FILE-9 (a.pdf)'.length - 2;
    expect(docReadingIsWhole('  brief  ', [], [])).toBe(true);
    expect(docReadingIsWhole('p'.repeat(room), files, [])).toBe(true);
    expect(docReadingIsWhole('p'.repeat(room + 1), files, [])).toBe(false);
    const row = { id: ID, ref: 'DOC-3', title: 'Minutes', revision: 2, projection: 'p'.repeat(room + 1), spaceId: SPACE, path: 'Work', localOnly: false, attachments: files, references: [] };
    expect(docSource(row, 'full').body).toContain('…');
    expect(docSource({ ...row, projection: 'p'.repeat(room) }, 'full').body).not.toContain('…');
  });

  it('[core:chat-read-item-references] the references line shows ref, cut title and origins in words; none, no line', () => {
    expect(referencesLine([])).toBe('');
    expect(
      referencesLine([
        { ref: 'DOC-5', title: 'Plan', origins: ['linked', 'mentions'] },
        { ref: 'TASK-9', title: 'T'.repeat(80), origins: ['mentioned_by'] },
      ]),
    ).toBe(`References: DOC-5 (Plan): linked, mentioned here; TASK-9 (${'T'.repeat(59)}…): mentions this item`);
  });

  it('[core:chat-read-item-references] the task and the doc reading carry the references line after the attachments, and the refs enter the mentions', () => {
    const references = [{ ref: 'DOC-5', title: 'Plan', origins: ['linked'] as const }];
    const task = taskSource({ ...TASK, references }, 'full');
    expect(task.body.endsWith('Attachments: FILE-2 (contract.pdf)\n\nReferences: DOC-5 (Plan): linked')).toBe(true);
    expect(task.mentions).toEqual(['FILE-2', 'DOC-5']);
    expect(taskSource({ ...TASK, references }, 'brief').body).not.toContain('References');
    const row = { id: ID, ref: 'DOC-3', title: 'Minutes', revision: 2, projection: 'Decided.', spaceId: SPACE, path: 'Work', localOnly: false, attachments: [{ ref: 'FILE-9', name: 'a.pdf' }], references };
    const doc = docSource(row, 'full');
    expect(doc.body).toBe('Decided.\n\nAttachments: FILE-9 (a.pdf)\n\nReferences: DOC-5 (Plan): linked');
    expect(doc.mentions).toEqual(['FILE-9', 'DOC-5']);
    expect(docSource({ ...row, attachments: [] }, 'full').body).toBe('Decided.\n\nReferences: DOC-5 (Plan): linked');
    expect(docSource(row, 'brief').body).toBe('Decided.');
  });

  it('[core:chat-read-item-references] a doc almost full: the references line takes room from the text, so the reading is whole only while text and lines fit', () => {
    const files = [{ ref: 'FILE-9', name: 'a.pdf' }];
    const references = [{ ref: 'DOC-5', title: 'Plan', origins: ['linked'] as const }];
    const trailer = `Attachments: FILE-9 (a.pdf)\n\n${referencesLine(references)}`;
    const room = CHAT_CONTEXT_ITEM_CHARS_MAX - trailer.length - 2;
    expect(docReadingIsWhole('p'.repeat(room + 1), files, [])).toBe(true);
    expect(docReadingIsWhole('p'.repeat(room), files, references)).toBe(true);
    expect(docReadingIsWhole('p'.repeat(room + 1), files, references)).toBe(false);
    const row = { id: ID, ref: 'DOC-3', title: 'Minutes', revision: 2, projection: 'p'.repeat(room + 1), spaceId: SPACE, path: 'Work', localOnly: false, attachments: files, references };
    expect(docSource(row, 'full').body).toContain('…');
    expect(docSource({ ...row, projection: 'p'.repeat(room) }, 'full').body).not.toContain('…');
    expect(docSource({ ...row, projection: 'p'.repeat(room) }, 'full').body.endsWith(trailer)).toBe(true);
  });

  it('[core:chat-rules] the file carries the excerpts that fit, the closest to the question first and shown in the order of the file', () => {
    const chunk = (ordinal: number, body: string, rank: number, revision = 1) => ({ ordinal, text: `Header\n\n${body}`, revision, extraction: null, rank });
    const picked = pickFileChunks([chunk(0, 'aaaa', 0.1), chunk(1, 'bbbb', 0.9, 4), chunk(2, 'cccc', 0.5, 2)], 12);
    expect(picked).toEqual({ text: 'bbbb\n\ncccc', revision: 4 });
    expect(pickFileChunks([chunk(0, 'x', 0.1), chunk(1, 'y', 0.1)], 100).text).toBe('x\n\ny');
    expect(pickFileChunks([chunk(0, 'large', 1)], 3)).toEqual({ text: '', revision: null });

    const source = fileSource({ ...FILE, chunks: [chunk(0, 'Penalty clause.', 1, 5)] }, 'full', 'en');
    expect(source).toMatchObject({ kind: 'file', citable: true, body: 'Penalty clause.', excerpt: 'Penalty clause.', revision: 5, where: 'Attachment of TASK-7', localOnly: true });
    expect(fileSource({ ...FILE, ownerRef: null, chunks: [chunk(0, 'z'.repeat(CHAT_EXCERPT_MAX * 2 + 10), 1)] }, 'brief', 'en')).toMatchObject({
      citable: false,
      where: 'Conversation attachment',
    });
  });

  it('[core:chat-attachment-place] the place of the file comes out in the language of the person, from a task or from the conversation', () => {
    const place = (ownerRef: string | null, locale: Locale) => fileSource({ ...FILE, ownerRef }, 'brief', locale).where;
    expect([place('TASK-7', 'en'), place(null, 'en')]).toEqual(['Attachment of TASK-7', 'Conversation attachment']);
    expect([place('TASK-7', 'pt-BR'), place(null, 'pt-BR')]).toEqual(['Anexo de TASK-7', 'Anexo da conversa']);
  });

  it('[core:chat-rules] the file without text says why, and the one not yet read warns; neither of the two is cited', () => {
    const noText = (extraction: string | null) => fileSource({ ...FILE, chunks: [{ ordinal: 0, text: 'Header', revision: 2, extraction, rank: 0 }] }, 'full', 'en');
    expect(fileSource(FILE, 'full', 'en')).toMatchObject({ body: FILE_PENDING_NOTE, excerpt: '', citable: false, revision: 1 });
    expect(noText('empty').body).toBe('No text: the file has no text.');
    expect(noText('unsupported').body).toBe('No text: the file type has no text reading.');
    expect(noText('too_large').body).toBe('No text: the file is too large to read its text.');
    expect(noText('failed').body).toBe('No text: the text of the file could not be read.');
    expect(noText(null).body).toBe('No text: the file has no text.');
  });

  it('[core:chat-rules] the list carries the open tasks, is not cited, and their refs count as read', () => {
    const row = {
      id: ID,
      name: 'Launch',
      spaceId: SPACE,
      path: 'Work › Projects',
      localOnly: false,
      tasks: [
        { ref: 'TASK-1', title: 'First', statusName: 'To do', dueDate: '2026-11-02' },
        { ref: 'TASK-2', title: 'Second', statusName: 'Doing', dueDate: null },
      ],
    };
    const source = listSource(row);
    expect(source).toMatchObject({ kind: 'list', ref: null, citable: false, mentions: ['TASK-1', 'TASK-2'], title: 'Launch' });
    expect(source.body).toBe('Open tasks:\n- TASK-1 · First · To do · due Nov 2, 2026\n- TASK-2 · Second · Doing');
    expect(listSource({ ...row, tasks: [] }).body).toBe('No open tasks.');
    expect(contextItemOf(source)).toEqual({ kind: 'list', id: ID, label: 'Launch', hint: 'Work › Projects' });
    expect(contextItemOf(taskSource(TASK, 'brief'))).toEqual({ kind: 'task', id: ID, label: 'Contract', hint: 'TASK-7' });
  });
});
