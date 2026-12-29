import { DOC_TASK_LINKS_MAX, TASK_DOC_LINKS_MAX } from '@physalis/contracts';
import { beforeEach, describe, expect, it } from 'vitest';

import { buildDocActions } from './docs';
import { citedTargets } from './engine/item-references';
import * as docLinks from './engine/doc-links';
import { getState, mutate, resetState } from './engine/store';
import { docByIdOrRef, docRefOf } from './selectors/docs';
import { docReferenceRows, mentionCandidatesOf, REFERENCES_PAGE, referencesOf, taskDocRows } from './selectors/references';

beforeEach(() => {
  resetState();
});

const taskId = (ref: string) => Object.values(getState().tasks).find((task) => task.ref === ref)?.id ?? '';
const docRows = (taskRef: string) => taskDocRows(getState(), taskRef)?.all ?? [];
const refsOf = (rows: { ref: string }[]) => rows.map((row) => row.ref);
const activityOf = (id: string) => getState().activity.filter((entry) => entry.taskId === id && entry.note !== undefined).map((entry) => `${entry.note?.action ?? ''} ${entry.note?.to ?? ''}`);

describe('[web:mock-item-references] the mentions derived from the text', () => {
  it('[web:mock-item-references] cites refs with the server criterion: uppercase, word boundaries, inside [[ ]], outside code, no repeats', () => {
    const cited = citedTargets('See TASK-7 and DOC-2, TASK-7 again. xDOC-3 DOC-4x `DOC-5` and [[TASK-8|alias]] and task-9.\n```\nDOC-6\n```\n~~~\nTASK-10\n~~~\nend DOC-11');
    expect(cited.refs).toEqual(['TASK-7', 'DOC-2', 'TASK-8', 'DOC-11']);
  });

  it('[web:mock-item-references] a wikilink by title is a title target, with alias, section and block left out, in lowercase', () => {
    expect(citedTargets('[[Hybrid Search|the search]] and [[Plan#Section]] and [[ ]]').wikilinks).toEqual(['hybrid search', 'plan']);
  });

  it('[web:mock-item-references] the task cites a doc in the description, and the doc cites the task in its text', () => {
    const rows = docRows('TASK-135');
    const byRef = Object.fromEntries(rows.map((row) => [row.ref, row.origins]));
    expect(byRef['DOC-2']).toEqual(['linked', 'mentions', 'mentioned_by']);
    expect(byRef['DOC-3']).toEqual(['linked']);
    expect(byRef['DOC-4']).toEqual(['mentions']);
  });

  it('[web:mock-item-references] erasing the ref from the description takes the doc out of the cited ones', () => {
    const id = taskId('TASK-135');
    mutate((state) => {
      const task = state.tasks[id];
      return task === undefined ? state : { ...state, tasks: { ...state.tasks, [id]: { ...task, descriptionMd: 'No refs.' } } };
    });
    const byRef = Object.fromEntries(docRows('TASK-135').map((row) => [row.ref, row.origins]));
    expect(byRef['DOC-2']).toEqual(['linked', 'mentioned_by']);
    expect(byRef['DOC-4']).toBeUndefined();
  });

  it('[web:mock-item-references] a comment of the task also cites a doc', () => {
    mutate((state) => ({
      ...state,
      comments: [...state.comments, { id: 'c-new', taskId: taskId('TASK-135'), authorId: state.currentActorId, at: state.now, bodyMd: 'Ver DOC-9.', editedAt: null, sessionId: null }],
    }));
    expect(docRows('TASK-135').find((row) => row.ref === 'DOC-9')?.origins).toEqual(['mentions']);
  });

  it('[web:mock-item-references] a doc that cites a task by wikilink on its title shows the task on the doc side', () => {
    const doc = docByIdOrRef(getState(), 'DOC-9');
    expect(doc).toBeDefined();
    mutate((state) => ({ ...state, docs: state.docs.map((item) => (docRefOf(item) === 'DOC-9' ? { ...item, contentMd: 'See TASK-135 and [[Notes on CRDT]].' } : item)) }));
    const rows = docReferenceRows(getState(), 'doc-raft')?.all ?? [];
    expect(rows.find((row) => row.ref === 'TASK-135')?.origins).toContain('mentions');
    expect(rows.find((row) => row.ref === 'DOC-8')?.origins).toEqual(['mentions']);
    expect(docReferenceRows(getState(), 'DOC-8')?.all.find((row) => row.ref === 'DOC-9')?.origins).toEqual(['mentioned_by']);
  });
});

describe('[web:mock-item-references] the explicit link', () => {
  it('[web:mock-item-references] links, shows "Linked" on both sides, and keeps the task revision', () => {
    const id = taskId('TASK-130');
    const revision = getState().tasks[id]?.revision;
    expect(docLinks.linkDocToTask(id, 'DOC-9')).toBe('ok');
    const row = docRows('TASK-130').find((item) => item.ref === 'DOC-9');
    expect(row?.origins).toEqual(['linked']);
    expect(typeof row?.linkId).toBe('string');
    expect(docReferenceRows(getState(), 'DOC-9')?.all.find((row) => row.ref === 'TASK-130')?.origins).toContain('linked');
    expect(getState().tasks[id]?.revision).toBe(revision);
  });

  it('[web:mock-item-references] the same pair is refused as already linked, in both directions of the call', () => {
    const id = taskId('TASK-135');
    expect(docLinks.linkDocToTask(id, 'DOC-3')).toBe('already-linked');
    expect(docLinks.linkTaskToDoc('doc-meeting', 'TASK-135')).toBe('already-linked');
  });

  it('[web:mock-item-references] refuses an archived task, a task or a doc that is gone', () => {
    const id = taskId('TASK-130');
    expect(docLinks.linkDocToTask(id, 'DOC-99')).toBe('missing');
    expect(docLinks.linkDocToTask('does-not-exist', 'DOC-9')).toBe('missing');
    expect(docLinks.linkTaskToDoc('DOC-9', 'TASK-99999')).toBe('missing');
    mutate((state) => {
      const task = state.tasks[id];
      return task === undefined ? state : { ...state, tasks: { ...state.tasks, [id]: { ...task, archived: true } } };
    });
    expect(docLinks.linkDocToTask(id, 'DOC-9')).toBe('task-archived');
  });

  it('[web:mock-item-references] refuses at the limit of docs per task and of tasks per doc', () => {
    const id = taskId('TASK-130');
    mutate((state) => ({
      ...state,
      docLinks: Array.from({ length: TASK_DOC_LINKS_MAX }, (_, index) => ({ id: `dl-x${String(index)}`, taskId: id, docId: `doc-ghost-${String(index)}`, authorId: state.currentActorId, at: state.now })),
    }));
    expect(docLinks.linkDocToTask(id, 'DOC-9')).toBe('limit');
    resetState();
    mutate((state) => ({
      ...state,
      docLinks: Array.from({ length: DOC_TASK_LINKS_MAX }, (_, index) => ({ id: `dl-y${String(index)}`, taskId: `task-ghost-${String(index)}`, docId: 'doc-raft', authorId: state.currentActorId, at: state.now })),
    }));
    expect(docLinks.linkDocToTask(taskId('TASK-130'), 'DOC-9')).toBe('limit');
  });

  it('[web:mock-item-references] unlinking removes only the explicit link; a link that is gone is "missing"', () => {
    const id = taskId('TASK-130');
    docLinks.linkDocToTask(id, 'DOC-9');
    const link = getState().docLinks.find((item) => item.taskId === id);
    expect(link).toBeDefined();
    expect(docLinks.unlinkDoc(link?.id ?? '')).toBe('ok');
    expect(docRows('TASK-130').find((row) => row.ref === 'DOC-9')).toBeUndefined();
    expect(docLinks.unlinkDoc(link?.id ?? '')).toBe('missing');
  });

  it('[web:mock-item-references] unlinking keeps the mention: only the "Linked" mark leaves the doc cited in the text', () => {
    const id = taskId('TASK-135');
    const link = getState().docLinks.find((item) => item.taskId === id && item.docId === 'doc-search');
    docLinks.unlinkDoc(link?.id ?? '');
    expect(docRows('TASK-135').find((row) => row.ref === 'DOC-2')).toMatchObject({ origins: ['mentions', 'mentioned_by'], linkId: null });
  });

  it('[web:mock-item-references] the history of the task gets "linked doc" and "unlinked doc" with the doc ref', () => {
    const id = taskId('TASK-130');
    docLinks.linkDocToTask(id, 'doc-raft');
    const link = getState().docLinks.find((item) => item.taskId === id);
    docLinks.unlinkDoc(link?.id ?? '');
    expect(activityOf(id)).toEqual(['linked doc DOC-9', 'unlinked doc DOC-9']);
  });

  it('[web:mock-item-references] an archived doc leaves the references and comes back with the link when restored', async () => {
    const actions = buildDocActions();
    await actions.archive('doc-meeting');
    expect(refsOf(docRows('TASK-135'))).not.toContain('DOC-3');
    await actions.restore('doc-meeting');
    expect(docRows('TASK-135').find((row) => row.ref === 'DOC-3')?.origins).toEqual(['linked']);
  });
});

describe('[web:mock-item-references] the order and the pages', () => {
  it('[web:mock-item-references] the linked ones come first, then the most recently updated, then by ref', () => {
    const rows = referencesOf(getState(), { kind: 'task', task: getState().tasks[taskId('TASK-135')] ?? never() });
    const linked = rows.filter((row) => row.origins.includes('linked')).length;
    expect(rows.slice(0, linked).every((row) => row.origins.includes('linked'))).toBe(true);
    expect(rows.slice(linked).every((row) => !row.origins.includes('linked'))).toBe(true);
    const updated = (ref: string) => getState().docs.find((doc) => docRefOf(doc) === ref)?.updatedAt ?? '';
    const linkedDocs = rows.slice(0, linked);
    expect(linkedDocs.map((row) => updated(row.ref))).toEqual([...linkedDocs.map((row) => updated(row.ref))].sort().reverse());
  });

  it('[web:mock-item-references] a task with more docs than a page has them all in the read, to be paged by the hook', () => {
    const rows = docRows('TASK-104');
    expect(rows.length).toBeGreaterThan(REFERENCES_PAGE);
    expect(new Set(refsOf(rows)).size).toBe(rows.length);
  });

  it('[web:mock-item-references] a task that is gone or archived has no read, and a doc by id or by ref is the same doc', () => {
    expect(taskDocRows(getState(), 'TASK-99999')).toBeNull();
    expect(docReferenceRows(getState(), 'doc-search')?.all).toEqual(docReferenceRows(getState(), 'DOC-2')?.all);
    expect(docReferenceRows(getState(), 'DOC-99')).toBeNull();
  });
});

describe('[web:mock-item-references] the candidates', () => {
  it('[web:mock-item-references] without a text only docs come, the most recent first', () => {
    const { options } = mentionCandidatesOf(getState(), '', ['task', 'doc']);
    expect(options.every((option) => option.kind === 'doc')).toBe(true);
    const dates = options.map((option) => getState().docs.find((doc) => docRefOf(doc) === option.ref)?.updatedAt ?? '');
    expect(dates).toEqual([...dates].sort().reverse());
  });

  it('[web:mock-item-references] only tasks without a text gives nothing', () => {
    expect(mentionCandidatesOf(getState(), '', ['task']).options).toEqual([]);
  });

  it('[web:mock-item-references] matches the title without accent or case, and the exact ref, of the asked kinds', () => {
    expect(mentionCandidatesOf(getState(), 'HÝBRID SEARCH', ['doc']).options.map((option) => option.ref)).toEqual(['DOC-2']);
    expect(mentionCandidatesOf(getState(), 'doc-2', ['doc']).options.map((option) => option.ref)).toEqual(['DOC-2']);
    const both = mentionCandidatesOf(getState(), 'search', ['task', 'doc']);
    expect(both.options.some((option) => option.kind === 'task')).toBe(true);
    expect(both.options.some((option) => option.kind === 'doc')).toBe(true);
    expect(mentionCandidatesOf(getState(), 'search', ['doc']).options.every((option) => option.kind === 'doc')).toBe(true);
    expect(mentionCandidatesOf(getState(), 'zzzz', ['task', 'doc']).options).toEqual([]);
  });

  it('[web:mock-item-references] a task target brings its status and a doc target brings none', () => {
    const { targets } = mentionCandidatesOf(getState(), 'search', ['task', 'doc']);
    expect(targets.find((target) => target.kind === 'task')?.status).toBeDefined();
    expect(targets.find((target) => target.kind === 'doc')?.status).toBeUndefined();
  });

  it('[web:mock-item-references] a doc made in the session takes a DOC ref derived from its id', async () => {
    const created = await buildDocActions().create({ kind: 'space', id: 'sp-physalis' });
    expect(created.ok).toBe(true);
    const id = created.ok ? created.id : '';
    expect(docRefOf({ id })).toMatch(/^DOC-1\d\d$/);
    expect(docRefOf({ id: 'DOC-31' })).toBe('DOC-31');
    expect(docRefOf({ id: 'no-default' })).toBe('no-default');
  });
});

function never(): never {
  throw new Error('absent fixture');
}
