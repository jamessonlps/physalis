import type { ChatPart, ChatProposedTask } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { messageOutputOf } from './chat.ts';
import {
  acceptedOutcome,
  assertFilesAvailable,
  assertUndecided,
  chosenFileIds,
  chosenTasks,
  discardedOutcome,
  normalizeAcceptProposal,
  normalizeProposalTarget,
  proposalHistoryNote,
  proposalIn,
  proposalOfParts,
  proposedTaskInput,
  requireProposal,
  supersededOutcome,
  withoutReplacement,
} from './chat-proposals.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';

const CONVERSATION = '019a0000-0000-7000-8000-000000001100';
const MESSAGE = '019a0000-0000-7000-8000-000000001101';
const PROPOSAL = '019a0000-0000-7000-8000-000000001102';
const LIST = '019a0000-0000-7000-8000-000000001103';
const AT = new Date('2026-11-21T12:00:00.000Z');

const FILE_A = '019a0000-0000-7000-8000-000000001104';
const FILE_B = '019a0000-0000-7000-8000-000000001105';
const CONTRACT = { fileId: FILE_B, ref: 'FILE-8', name: 'contract.pdf' } as const;
const SHEET = { fileId: FILE_A, ref: 'FILE-9', name: 'costs.csv' } as const;
const FIRST: ChatProposedTask = { title: 'Review the contract', description: 'Read the clauses', dueDate: '2026-11-27', priority: 'high', files: [CONTRACT, SHEET] };
const TASKS: ChatProposedTask[] = [
  FIRST,
  { title: 'Call the client', description: null, dueDate: null, priority: null, files: [] },
  { title: 'Send the proposal', description: null, dueDate: null, priority: 'normal', files: [CONTRACT] },
];
const PARTS: ChatPart[] = [
  { type: 'text', text: 'I proposed 3 tasks.' },
  { type: 'task_proposal', proposalId: PROPOSAL, listId: LIST, tasks: TASKS, replaces: null },
];

function failureOf(run: () => unknown) {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

describe('[core:chat-proposal-rules] pure rules of the task proposal', () => {
  it('[core:chat-proposal-rules] the accept request is normalized with the indexes in order; invalid ids and body are validation', () => {
    expect(normalizeAcceptProposal(CONVERSATION, MESSAGE, PROPOSAL, { listId: LIST, taskIndexes: [2, 0] })).toEqual({
      conversationId: CONVERSATION,
      messageId: MESSAGE,
      proposalId: PROPOSAL,
      listId: LIST,
      taskIndexes: [0, 2],
    });
    expect(normalizeProposalTarget(CONVERSATION, MESSAGE, PROPOSAL)).toEqual({ conversationId: CONVERSATION, messageId: MESSAGE, proposalId: PROPOSAL });
    expect(failureOf(() => normalizeProposalTarget(CONVERSATION, MESSAGE, 'p-1'))).toEqual({ kind: 'validation', issues: [{ path: ['proposalId'], code: 'invalid_format' }] });
    expect(failureOf(() => normalizeAcceptProposal(CONVERSATION, MESSAGE, PROPOSAL, { listId: LIST, taskIndexes: [1, 1] }))).toMatchObject({ kind: 'validation' });
    expect(failureOf(() => normalizeAcceptProposal('x', MESSAGE, PROPOSAL, { listId: LIST, taskIndexes: [0] }))).toEqual({ kind: 'validation', issues: [{ path: ['conversationId'], code: 'invalid_format' }] });
  });

  it('[core:chat-proposal-rules] the proposal is found by id in the parts; without it, it is not_found chat_message; a decided one is proposal_decided', () => {
    expect(proposalIn(PARTS, PROPOSAL)).toEqual({ proposalId: PROPOSAL, listId: LIST, tasks: TASKS, replaces: null });
    expect(proposalOfParts(PARTS)).toEqual({ proposalId: PROPOSAL, listId: LIST, tasks: TASKS, replaces: null });
    expect(proposalOfParts([{ type: 'text', text: 'oi' }])).toBeNull();
    const replacing: ChatPart[] = [PARTS[0] ?? { type: 'text', text: '' }, { type: 'task_proposal', proposalId: PROPOSAL, listId: LIST, tasks: TASKS, replaces: MESSAGE }];
    expect(withoutReplacement(replacing)).toEqual(PARTS);
    expect(proposalIn(PARTS, MESSAGE)).toBeNull();
    expect(requireProposal(PARTS, PROPOSAL).tasks).toHaveLength(3);
    expect(failureOf(() => requireProposal([{ type: 'text', text: 'oi' }], PROPOSAL))).toEqual({ kind: 'not_found', resource: 'chat_message' });
    expect(() => {
      assertUndecided(false);
    }).not.toThrow();
    expect(
      failureOf(() => {
        assertUndecided(true);
      }),
    ).toEqual({ kind: 'validation', issues: [{ path: ['proposalId'], code: 'proposal_decided' }] });
  });

  it('[core:chat-proposal-rules] the chosen ones come out in index order; an index outside is index_out_of_range; the create request carries what the proposal has', () => {
    const proposal = { proposalId: PROPOSAL, listId: null, tasks: TASKS, replaces: null };
    expect(chosenTasks(proposal, [0, 2]).map((task) => task.title)).toEqual(['Review the contract', 'Send the proposal']);
    expect(failureOf(() => chosenTasks(proposal, [1, 3]))).toEqual({ kind: 'validation', issues: [{ path: ['taskIndexes', 1], code: 'index_out_of_range' }] });
    expect(proposedTaskInput(LIST, FIRST)).toEqual({ listId: LIST, title: 'Review the contract', descriptionMd: 'Read the clauses', dueDate: '2026-11-27', priority: 'high' });
    expect(acceptedOutcome(LIST, [{ id: MESSAGE, ref: 'TASK-4', title: 'Review the contract' }])).toEqual({ state: 'accepted', listId: LIST, tasks: [{ id: MESSAGE, ref: 'TASK-4', title: 'Review the contract' }] });
    expect(discardedOutcome()).toEqual({ state: 'discarded', listId: null, tasks: [] });
    expect(supersededOutcome()).toEqual({ state: 'superseded', listId: null, tasks: [] });
  });

  it('[core:chat-proposal-files] the chosen tasks lock their files once each, in id order, and refuse the accept when one is no longer available', () => {
    expect(chosenFileIds(TASKS)).toEqual([FILE_A, FILE_B]);
    expect(chosenFileIds([TASKS[1] ?? FIRST])).toEqual([]);
    expect(() => {
      assertFilesAvailable(TASKS, new Set([FILE_A, FILE_B]));
    }).not.toThrow();
    expect(
      failureOf(() => {
        assertFilesAvailable(TASKS, new Set([FILE_A]));
      }),
    ).toEqual({
      kind: 'validation',
      issues: [
        { path: ['taskIndexes', 0], code: 'proposal_file_unavailable' },
        { path: ['taskIndexes', 2], code: 'proposal_file_unavailable' },
      ],
    });
  });

  it('[core:chat-proposal-files] the history note carries the id and the state: pending with the files, accepted with the created refs, discarded and superseded', () => {
    const proposal = { proposalId: PROPOSAL, listId: LIST, tasks: TASKS, replaces: null };
    expect(proposalHistoryNote(proposal, null)).toBe(
      `[Brain proposal ${PROPOSAL}, pending (the person has not accepted or discarded it yet): 1. Review the contract (files: FILE-8 contract.pdf, FILE-9 costs.csv); 2. Call the client; 3. Send the proposal (files: FILE-8 contract.pdf).]`,
    );
    expect(proposalHistoryNote(proposal, acceptedOutcome(LIST, [{ id: MESSAGE, ref: 'TASK-4', title: 'Review the contract' }]))).toBe(
      `[Brain proposal ${PROPOSAL}, accepted by the person, with the proposed files attached to the accepted tasks: TASK-4 Review the contract.]`,
    );
    const withoutFiles = { ...proposal, tasks: [{ ...FIRST, files: [] }] };
    expect(proposalHistoryNote(withoutFiles, acceptedOutcome(LIST, []))).toBe(`[Brain proposal ${PROPOSAL}, accepted by the person: the created tasks no longer exist.]`);
    expect(proposalHistoryNote(withoutFiles, discardedOutcome())).toBe(`[Brain proposal ${PROPOSAL}, discarded by the person: 1. Review the contract.]`);
    expect(proposalHistoryNote(withoutFiles, supersededOutcome())).toBe(`[Brain proposal ${PROPOSAL}, replaced by a newer proposal: 1. Review the contract.]`);
  });

  it('[core:chat-proposal-rules] the read response brings the pending proposal (outcome null); without the part, without the field', () => {
    const stored = { id: MESSAGE, seq: 2, role: 'assistant' as const, status: 'done' as const, createdAt: AT, provider: null, model: null, errorCode: null };
    expect(messageOutputOf({ ...stored, parts: PARTS }, null).proposal).toEqual({ proposalId: PROPOSAL, listId: LIST, tasks: TASKS, replaces: null, outcome: null });
    expect(messageOutputOf({ ...stored, parts: [{ type: 'text', text: 'Oi' }] }, null)).not.toHaveProperty('proposal');
  });
});
