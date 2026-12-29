import type { AiBasisItem } from '@physalis/contracts';
import { CHAT_EDIT_ALREADY_UNDONE } from '@physalis/contracts';
import { forceLocale } from '@physalis/i18n/testing';
import { describe, expect, it } from 'vitest';

forceLocale('en');
const ai = await import('./ai-actions');
const edits = await import('./chat-edits');
const title = await import('./chat-save-title');
const { ApiError } = await import('../core/errors');
const ui = await import('@physalis/ui');

const occurrence = (outcome: 'archived' | 'kept') => ({ taskId: 'x', ref: 'TASK-2', title: 'x', outcome });
const error = (init: Omit<ConstructorParameters<typeof ApiError>[0], 'traceId'>) => new ApiError({ traceId: 't', ...init });

describe('[i18n:chat-en] the AI actions in English', () => {
  it('[i18n:chat-en] what Brain read, with counts', () => {
    const basis: AiBasisItem[] = [
      { kind: 'title', count: null },
      { kind: 'parent', count: null },
      { kind: 'description', count: null },
      { kind: 'subtasks', count: 0 },
      { kind: 'subtasks', count: 1 },
      { kind: 'subtasks', count: null },
      { kind: 'checklist', count: 1 },
      { kind: 'comments', count: 2 },
      { kind: 'comments', count: null },
      { kind: 'fields', count: 1 },
      { kind: 'people', count: 1 },
      { kind: 'tags', count: 1 },
    ];
    expect(ai.basisPhrases(basis, 'description')).toEqual([
      'the title',
      'the parent task',
      'the current description',
      '0 subtasks',
      '1 subtask',
      'the existing subtasks',
      'the checklist',
      '2 comments',
      'the comments',
      "this list's fields",
      'the people and agents',
      'the tags',
    ]);
  });

  it('[i18n:chat-en] each failure says what was not done', () => {
    expect(ai.NO_NEW_SUBTASKS_TEXT).toBe("Brain didn't find new subtasks beyond the existing ones.");
    expect(ai.FILTER_NOT_UNDERSTOOD_TEXT).toContain("Brain didn't understand the filter.");
    const cases = [
      [error({ kind: 'conflict', status: 409, reason: 'ai_daily_limit' }), "Today's AI spending limit was reached."],
      [error({ kind: 'conflict', status: 409, reason: 'ai_too_many_calls' }), 'Too many AI calls are in progress.'],
      [error({ kind: 'conflict', status: 409, reason: 'ai_policy_local_only' }), 'This space is local only'],
      [error({ kind: 'rejected', status: 502, aiFailure: 'not_configured' }), "AI isn't set up on this server."],
      [error({ kind: 'rejected', status: 502, aiFailure: 'timeout' }), 'Brain took too long to respond.'],
      [error({ kind: 'rejected', status: 502, aiFailure: 'invalid_output' }), "Brain answered in a format that couldn't be used."],
      [error({ kind: 'not-found', status: 404 }), 'The list no longer exists.'],
      [error({ kind: 'validation', status: 422, issues: [{ path: [], code: 'task_is_subtask' }] }), "A subtask can't have subtasks."],
      [new TypeError('x'), "Brain didn't respond."],
      [error({ kind: 'rejected', status: 502 }), "Brain didn't respond."],
    ] as const;
    for (const [failure, start] of cases) {
      const text = ai.aiFailureText(failure, 'filter');
      expect(text.startsWith(start)).toBe(true);
      expect(text).toContain("The filter wasn't created and nothing was changed.");
    }
    expect(ai.aiFailureText(error({ kind: 'not-found', status: 404 }), 'subtasks')).toBe('The task no longer exists. No subtasks were created.');
    expect(ai.aiFailureText(new TypeError('x'), 'description')).toBe(
      "Brain didn't respond. The description wasn't written and nothing was changed. Try again.",
    );
  });

  it('[i18n:chat-en] the notices of the created subtasks', () => {
    const traced = () => 'Traced.';
    expect(ai.subtasksCreatedNotice(['a'], [{ ok: true }], traced)).toEqual({ ok: true, title: 'Subtask created' });
    expect(ai.subtasksCreatedNotice(['a', 'b'], [{ ok: true }, { ok: true }], traced)).toEqual({ ok: true, title: '2 subtasks created' });
    expect(ai.subtasksCreatedNotice(['a', 'b'], [{ ok: true }, { ok: false, reason: 'not-found' }], traced)).toEqual({
      ok: false,
      title: '1 of 2 subtasks was created',
      description: 'The task no longer exists. Missing: b.',
    });
    expect(ai.subtasksCreatedNotice(['a'], [{ ok: false, reason: 'failed', traceId: null }], traced)).toEqual({
      ok: false,
      title: 'No subtasks were created',
      description: 'Traced. Missing: a.',
    });
    expect(ai.subtasksCreatedNotice(['a'], [], traced)).toMatchObject({ description: 'Try again. Missing: a.' });
  });
});

describe('[i18n:chat-en] the undo of what Brain did, in English', () => {
  it('[i18n:chat-en] each refusal', () => {
    expect(edits.undoOccurrenceText(occurrence('archived'))).toBe('The next occurrence TASK-2, created by this edit, was archived.');
    expect(edits.undoOccurrenceText(occurrence('kept'))).toContain('was kept');
    const failures = [{ reason: 'changed-after' }, { reason: 'not-found' }, { reason: 'failed', traceId: null }] as const;
    expect(failures.map(edits.undoDocActionFailureText)).toEqual([
      "The doc changed after this action. Nothing was undone, so that change isn't lost.",
      'This action no longer exists.',
      "Couldn't undo right now. Try again.",
    ]);
    expect(failures.map(edits.undoStructureActionFailureText)).toEqual([
      "This changed after the action. Nothing was undone, so that change isn't lost.",
      'This action no longer exists.',
      "Couldn't undo right now. Try again.",
    ]);
    expect(failures.map(edits.undoEditFailureText)).toEqual([
      "The task changed after this edit. Nothing was undone, so that change isn't lost.",
      'This edit no longer exists.',
      "Couldn't undo right now. Try again.",
    ]);
    const docEdit = [...failures, { reason: 'not-applied' }, { reason: 'already-undone' }] as const;
    expect(docEdit.map(edits.undoDocEditFailureText)).toEqual([
      "The text changed after this edit. Check the doc's history.",
      "The doc or this edit is no longer available. Check the doc's history.",
      "Couldn't undo right now. Try again.",
      'There is nothing to undo in this edit.',
      'This edit was already undone.',
    ]);
    const refusal = error({ kind: 'validation', status: 422, issues: [{ path: [], code: CHAT_EDIT_ALREADY_UNDONE }] });
    expect(edits.undoDocEditFailureOf(refusal)).toEqual({ reason: 'already-undone' });
  });
});

describe('[i18n:chat-en] the interface rules in English', () => {
  it('[i18n:chat-en] the saved answer, its sources and the default titles', () => {
    expect(title.saveTitleFor('```a```', '```b```')).toBe('Chat answer');
    expect(ui.chatTitleFrom('')).toBe('New conversation');
    const citation = { n: 1, kind: 'task', ref: 'TASK-1', title: 'Plan', revision: 3, excerpt: '' } as const;
    expect(ui.answerSavedMarkdown('Text [1]', [citation])).toBe('Text [1]\n\n## Sources\n\n- [1] TASK-1 · Plan (revision 3)');
    expect(ui.answerTextForCopy('Text [1]', [citation])).toBe('Text [1]\n\nSources:\n[1] TASK-1 (revision 3): Plan');
  });

  it('[i18n:chat-en] the sentences built in functions', () => {
    expect([0, 1, 2].map(ui.proposalCreateLabel)).toEqual(['Create tasks', 'Create 1 task', 'Create 2 tasks']);
    expect(ui.proposalAcceptedText(2, null)).toBe('Created 2 tasks');
    expect(ui.structureActionPlaceText({ from: ['Home'], to: ['Home', 'Works'], reordered: false })).toBe('From Home to Home › Works');
    expect([0, 1, 2].map(ui.docEditKeptText)).toEqual([
      '0 passages changed later were left as is.',
      '1 passage changed later was left as is.',
      '2 passages changed later were left as is.',
    ]);
    expect([0, 1, 2].map(ui.goldenPendingSummary)).toEqual(['Nothing to review', '1 answer to review', '2 answers to review']);
    expect([0, 1, 2].map(ui.unsupportedClaimsText)).toEqual([null, '1 claim with no source', '2 claims with no source']);
    expect(ui.goldenCauseOptionLabel('search', 'search')).toBe("Search (didn't find something that exists), suggested");
    expect(ui.goldenDecidedText({ state: 'rejected', decidedAt: '2026-10-27T12:00:00Z' })).toMatch(/^Rejected by you on Oct 27, 2026 at /);
    expect(ui.goldenDecisionErrorText('failed', 'abc')).toBe("Couldn't save the decision. Nothing was changed. Try again. Trace ID: abc");
    expect(ui.usageRowCostText({ providerKind: 'cloud', costMicros: 12_500_000 })).toBe('$12.5000');
    expect(ui.chatFailureText({ kind: 'limit', providerId: 'anthropic', limit: '$5.00', resetsAt: '2026-10-27T13:05:00Z' }, '2026-10-27T12:00:00Z')).toEqual({
      title: 'Daily limit reached',
      body: 'The limit of $5.00 per day was reached and resets in 1 h 05 min. Choose another model to continue now.',
    });
  });
});
