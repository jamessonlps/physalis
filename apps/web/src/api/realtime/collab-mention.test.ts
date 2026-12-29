import { ReferencedItem } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';

import { toDocMentionCandidate, UNTITLED_DOC } from './collab-mention';

const LIST = '00000000-0000-4000-8000-0000000000c1';
const DOC_A = '00000000-0000-4000-8000-0000000009a1';
const TASK_A = '00000000-0000-4000-8000-000000000101';
const TODO = '00000000-0000-4000-8000-0000000000d1';

const doc = (title: string) => ReferencedItem.parse({ kind: 'doc', id: DOC_A, ref: 'DOC-3', title, location: { kind: 'list', id: LIST } });
const task = ReferencedItem.parse({ kind: 'task', id: TASK_A, ref: 'TASK-7', title: 'Paint the living room', listId: LIST, statusId: TODO, statusGroup: 'not_started' });

describe('[web-api:collaboration-mention] the mention candidates of the block editor', () => {
  it('[web-api:collaboration-mention] a server item becomes the ref and the title the editor shows, tasks and docs alike', () => {
    expect(toDocMentionCandidate(doc('Trip plan'))).toEqual({ ref: 'DOC-3', title: 'Trip plan' });
    expect(toDocMentionCandidate(task)).toEqual({ ref: 'TASK-7', title: 'Paint the living room' });
  });

  it('[web-api:collaboration-mention] an untitled doc (empty or only spaces) reads "Untitled"', () => {
    expect(UNTITLED_DOC).toBe('Untitled');
    expect(toDocMentionCandidate(doc(''))).toEqual({ ref: 'DOC-3', title: 'Untitled' });
    expect(toDocMentionCandidate(doc('   '))).toEqual({ ref: 'DOC-3', title: 'Untitled' });
  });
});
