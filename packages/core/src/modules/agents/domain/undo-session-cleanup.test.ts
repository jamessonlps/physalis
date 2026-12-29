import { UNDO_COMMENT_EXCERPT_MAX } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import {
  commentExcerpt,
  planCommentUndo,
  planContainerUndo,
  planDocUndo,
  type ContainerChildren,
  type SessionComment,
  type SessionContainer,
  type SessionDoc,
} from './undo-session.ts';

const NO_CHILDREN: ContainerChildren = { tasks: [], docs: [], lists: [], folders: [] };

function comment(id: string, overrides: Partial<SessionComment> = {}): SessionComment {
  return { id, taskId: 'task', taskRef: 'TASK-1', bodyMd: `Comment ${id}`, deleted: false, activityId: `act-${id}`, ...overrides };
}

function container(kind: SessionContainer['kind'], id: string, overrides: Partial<SessionContainer> = {}): SessionContainer {
  return { kind, id, name: `Name ${id}`, archived: false, activityId: `act-${id}`, depth: kind === 'folder' ? 1 : 0, ...overrides };
}

const effects = (plan: ReturnType<typeof planContainerUndo>) =>
  plan.containers.map((entry) => [entry.container.id, entry.effect, entry.reason]);

describe('[core:undo-plan-comments-and-containers] plan of the comments and the containers', () => {
  it('[core:undo-plan-comments-and-containers] a comment already deleted stays out; one already compensated only counts', () => {
    const plan = planCommentUndo(
      [comment('c1'), comment('c2', { deleted: true }), comment('c3', { deleted: true }), comment('c4')],
      new Set(['act-c3']),
    );

    expect(plan.comments.map((entry) => entry.comment.id)).toEqual(['c1', 'c4']);
    expect(plan.comments[0]?.excerpt).toBe('Comment c1');
    expect(plan.alreadyUndone).toBe(1);
  });

  it('[core:undo-plan-comments-and-containers] the excerpt joins spaces and cuts at 120 characters with an ellipsis, without splitting an emoji', () => {
    expect(commentExcerpt('  Line one\n\n  line   two ')).toBe('Line one line two');
    const long = commentExcerpt('a'.repeat(200));
    expect(long).toHaveLength(UNDO_COMMENT_EXCERPT_MAX);
    expect(long.endsWith('…')).toBe(true);
    const emoji = commentExcerpt(`${'b'.repeat(118)}😀😀😀`);
    expect(emoji).toBe(`${'b'.repeat(118)}…`);
    expect(commentExcerpt('c'.repeat(UNDO_COMMENT_EXCERPT_MAX))).toBe('c'.repeat(UNDO_COMMENT_EXCERPT_MAX));
  });

  it('[core:undo-plan-comments-and-containers] decides bottom-up: an empty list, folder and space that only held it are archived', () => {
    const created = [container('space', 's'), container('folder', 'f'), container('list', 'l')];
    const children: ContainerChildren = {
      docs: [],
      tasks: [{ id: 't1', listId: 'l' }, { id: 't2', listId: 'l' }],
      lists: [{ id: 'l', spaceId: 's', folderId: 'f' }],
      folders: [{ id: 'f', spaceId: 's', parentFolderId: null }],
    };

    const plan = planContainerUndo(created, children, new Set(['t1', 't2']), new Set(), new Set());

    expect(effects(plan)).toEqual([
      ['l', 'archive', 'created_by_session'],
      ['f', 'archive', 'created_by_session'],
      ['s', 'archive', 'created_by_session'],
    ]);
    expect(plan.alreadyUndone).toBe(0);
  });

  it('[core:undo-plan-comments-and-containers] a preserved task (not archived by the undo) keeps its list and its parents', () => {
    const created = [container('space', 's'), container('folder', 'f'), container('list', 'l')];
    const children: ContainerChildren = {
      docs: [],
      tasks: [{ id: 't1', listId: 'l' }, { id: 'preserved', listId: 'l' }],
      lists: [{ id: 'l', spaceId: 's', folderId: 'f' }],
      folders: [{ id: 'f', spaceId: 's', parentFolderId: null }],
    };

    expect(effects(planContainerUndo(created, children, new Set(['t1']), new Set(), new Set()))).toEqual([
      ['l', 'preserve', 'container_not_empty'],
      ['f', 'preserve', 'container_not_empty'],
      ['s', 'preserve', 'container_not_empty'],
    ]);
  });

  it('[core:undo-plan-comments-and-containers] a visible child from outside keeps the container and the parents; the rest that is empty is archived', () => {
    const created = [container('space', 's'), container('folder', 'f'), container('list', 'l'), container('space', 's2')];
    const children: ContainerChildren = {
      docs: [],
      tasks: [],
      lists: [
        { id: 'l', spaceId: 's', folderId: 'f' },
        { id: 'from-outside', spaceId: 's', folderId: 'f' },
        { id: 'from-outside-in-the-space', spaceId: 's2', folderId: null },
      ],
      folders: [{ id: 'f', spaceId: 's', parentFolderId: null }],
    };

    expect(effects(planContainerUndo(created, children, new Set(), new Set(), new Set()))).toEqual([
      ['l', 'archive', 'created_by_session'],
      ['f', 'preserve', 'container_not_empty'],
      ['s', 'preserve', 'container_not_empty'],
      ['s2', 'preserve', 'container_not_empty'],
    ]);
  });

  it('[core:undo-plan-comments-and-containers] a list directly in the space counts as its child; a list archived by the plan does not', () => {
    const created = [container('space', 's'), container('list', 'l')];
    const children: ContainerChildren = { tasks: [], docs: [], lists: [{ id: 'l', spaceId: 's', folderId: null }], folders: [] };

    expect(effects(planContainerUndo(created, children, new Set(), new Set(), new Set()))).toEqual([
      ['l', 'archive', 'created_by_session'],
      ['s', 'archive', 'created_by_session'],
    ]);
  });

  it('[core:undo-plan-comments-and-containers] a container already archived stays out; one archived by an undo enters the count', () => {
    const created = [container('list', 'l', { archived: true }), container('folder', 'f', { archived: true }), container('space', 's')];

    const plan = planContainerUndo(created, NO_CHILDREN, new Set(), new Set(), new Set(['act-l']));

    expect(effects(plan)).toEqual([['s', 'archive', 'created_by_session']]);
    expect(plan.alreadyUndone).toBe(1);
  });
});

function doc(id: string, overrides: Partial<SessionDoc> = {}): SessionDoc {
  return {
    id,
    ref: `DOC-${id}`,
    title: `Title ${id}`,
    archived: false,
    deleted: false,
    archivedAt: null,
    deletedAt: null,
    createdActivityId: `act-${id}`,
    lifecycle: [],
    changedAfter: false,
    spaceId: null,
    folderId: null,
    listId: null,
    ...overrides,
  };
}

const docEffects = (plan: ReturnType<typeof planDocUndo>) => plan.docs.map((entry) => [entry.doc.id, entry.effect, entry.reason]);

describe('[core:undo-plan-docs] plan of the session\'s docs', () => {
  it('[core:undo-plan-docs] the doc created by the session is archived, even if the session attached it later; what already existed keeps its text', () => {
    const plan = planDocUndo([doc('new'), doc('old', { createdActivityId: null }), doc('created-and-attached')], new Set());

    expect(docEffects(plan)).toEqual([
      ['new', 'archive', 'created_by_session'],
      ['old', 'preserve', 'doc_text_kept'],
      ['created-and-attached', 'archive', 'created_by_session'],
    ]);
    expect(plan.alreadyUndone).toBe(0);
  });

  it('[core:undo-plan-docs] a doc already archived stays out; one archived by an undo (with compensation) only enters the count', () => {
    const plan = planDocUndo(
      [
        doc('undone', { archived: true }),
        doc('archived-by-the-person', { archived: true }),
        doc('old-archived', { archived: true, createdActivityId: null }),
        doc('active'),
      ],
      new Set(['act-undone']),
    );

    expect(docEffects(plan)).toEqual([['active', 'archive', 'created_by_session']]);
    expect(plan.alreadyUndone).toBe(1);
  });

  it('[core:undo-plan-docs] a preserved doc keeps the container and the parents; a doc archived by the plan does not count', () => {
    const created = [container('space', 's'), container('folder', 'f'), container('list', 'l')];
    const children: ContainerChildren = {
      tasks: [],
      docs: [
        { id: 'new', spaceId: null, folderId: null, listId: 'l' },
        { id: 'old', spaceId: null, folderId: 'f', listId: null },
      ],
      lists: [{ id: 'l', spaceId: 's', folderId: 'f' }],
      folders: [{ id: 'f', spaceId: 's', parentFolderId: null }],
    };

    expect(effects(planContainerUndo(created, children, new Set(), new Set(['new']), new Set()))).toEqual([
      ['l', 'archive', 'created_by_session'],
      ['f', 'preserve', 'container_not_empty'],
      ['s', 'preserve', 'container_not_empty'],
    ]);
    const onlyArchived: ContainerChildren = { ...children, docs: [children.docs[0] ?? { id: 'new', spaceId: null, folderId: null, listId: 'l' }] };
    expect(effects(planContainerUndo(created, onlyArchived, new Set(), new Set(['new']), new Set()))).toEqual([
      ['l', 'archive', 'created_by_session'],
      ['f', 'archive', 'created_by_session'],
      ['s', 'archive', 'created_by_session'],
    ]);
  });

  it('[core:undo-plan-docs] a doc directly in the space keeps the space if it stays, and does not keep it if it is archived', () => {
    const created = [container('space', 's')];
    const children: ContainerChildren = { tasks: [], docs: [{ id: 'd', spaceId: 's', folderId: null, listId: null }], lists: [], folders: [] };

    expect(effects(planContainerUndo(created, children, new Set(), new Set(), new Set()))).toEqual([['s', 'preserve', 'container_not_empty']]);
    expect(effects(planContainerUndo(created, children, new Set(), new Set(['d']), new Set()))).toEqual([['s', 'archive', 'created_by_session']]);
  });
});
