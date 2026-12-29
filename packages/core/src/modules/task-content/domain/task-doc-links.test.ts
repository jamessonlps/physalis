import { DOC_TASK_LINKS_MAX, TASK_DOC_LINKS_MAX } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { activityDetail } from '../../tasks/domain/task-activity.ts';
import { linkActivityPayloads, normalizeCreateTaskDocLinkInput, taskDocLinkRefusalOf } from './task-doc-links.ts';

const TASK = '019a0000-0000-7000-8000-000000005001';
const DOC = '019a0000-0000-7000-8000-000000005002';
const LINK = '019a0000-0000-7000-8000-000000005003';

function failureOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('did not fail');
}

describe('[core:task-doc-link-rules] the rules of the link between a task and a doc', () => {
  it('[core:task-doc-link-rules] the request: the task of the route and the UUID of the doc', () => {
    expect(normalizeCreateTaskDocLinkInput(TASK, { docId: DOC })).toEqual({ taskId: TASK, docId: DOC });
    expect(failureOf(() => normalizeCreateTaskDocLinkInput('TASK-1', { docId: DOC }))).toMatchObject({ kind: 'validation', issues: [{ path: ['taskId'] }] });
    expect(failureOf(() => normalizeCreateTaskDocLinkInput(TASK, { docId: 'DOC-2' }))).toMatchObject({ kind: 'validation', issues: [{ path: ['docId'] }] });
    expect(failureOf(() => normalizeCreateTaskDocLinkInput(TASK, {}))).toMatchObject({ kind: 'validation', issues: [{ path: ['docId'] }] });
  });

  it('[core:task-doc-link-rules] already_linked comes before the limit, and the limits of both ends', () => {
    const room = { alreadyLinked: false, docsOfTask: TASK_DOC_LINKS_MAX - 1, tasksOfDoc: DOC_TASK_LINKS_MAX - 1 };
    expect(taskDocLinkRefusalOf(room)).toBeNull();
    expect(taskDocLinkRefusalOf({ ...room, docsOfTask: TASK_DOC_LINKS_MAX })).toBe('links_limit');
    expect(taskDocLinkRefusalOf({ ...room, tasksOfDoc: DOC_TASK_LINKS_MAX })).toBe('links_limit');
    expect(taskDocLinkRefusalOf({ alreadyLinked: true, docsOfTask: TASK_DOC_LINKS_MAX, tasksOfDoc: DOC_TASK_LINKS_MAX })).toBe('already_linked');
  });

  it('[core:task-doc-link-rules] the activity payload carries otherKind on both ends of a task-doc link', () => {
    expect(linkActivityPayloads({ linkId: LINK, relation: 'related', inverse: 'related', taskRef: 'TASK-1', otherRef: 'DOC-2', otherKind: 'doc' })).toEqual({
      own: { linkId: LINK, relation: 'related', otherKind: 'doc', ref: 'DOC-2' },
      theirs: { linkId: LINK, relation: 'related', otherKind: 'task', ref: 'TASK-1' },
    });
  });

  it('[core:task-doc-link-rules] a link between tasks keeps the payload it always had', () => {
    const expected = { own: { linkId: LINK, relation: 'blocks', ref: 'TASK-2' }, theirs: { linkId: LINK, relation: 'blocked_by', ref: 'TASK-1' } };
    expect(linkActivityPayloads({ linkId: LINK, relation: 'blocks', inverse: 'blocked_by', taskRef: 'TASK-1', otherRef: 'TASK-2' })).toEqual(expected);
    expect(linkActivityPayloads({ linkId: LINK, relation: 'blocks', inverse: 'blocked_by', taskRef: 'TASK-1', otherRef: 'TASK-2', otherKind: 'task' })).toEqual(expected);
  });

  it('[core:task-doc-link-rules] the history detail reads otherKind, and an old row without it is a task', () => {
    expect(activityDetail('add_link', null, { linkId: LINK, relation: 'related', otherKind: 'doc', ref: 'DOC-2' })).toEqual({
      kind: 'link',
      linkId: LINK,
      relation: 'related',
      otherKind: 'doc',
      ref: 'DOC-2',
    });
    expect(activityDetail('remove_link', { linkId: LINK, relation: 'related', otherKind: 'task', ref: 'TASK-1' }, null)).toMatchObject({ otherKind: 'task', ref: 'TASK-1' });
    expect(activityDetail('add_link', null, { linkId: LINK, relation: 'related', ref: 'TASK-3' })).toMatchObject({ otherKind: 'task', ref: 'TASK-3' });
    expect(() => activityDetail('add_link', null, { linkId: LINK, relation: 'related', otherKind: 'doc', ref: 'TASK-3' })).toThrow();
  });
});
