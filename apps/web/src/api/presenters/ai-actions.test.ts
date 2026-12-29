import { it, expect, describe } from 'vitest';
import type { AiBasisItem } from '@physalis/contracts';

import { ApiError } from '../core/errors';
import { basisPhrases, aiFailureText, subtasksCreatedNotice, type AiActionKind } from './ai-actions';

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

describe('[web-api:ai-app-adapter] what the Brain read, in sentences', () => {
  it('[web-api:ai-app-adapter] each kind of base becomes the mock sentence, singular and plural', () => {
    const all: AiBasisItem[] = [
      { kind: 'title', count: null },
      { kind: 'parent', count: null },
      { kind: 'description', count: null },
      { kind: 'subtasks', count: 1 },
      { kind: 'checklist', count: 4 },
      { kind: 'comments', count: 1 },
      { kind: 'fields', count: 3 },
      { kind: 'people', count: 2 },
      { kind: 'tags', count: 5 },
    ];
    expect(basisPhrases(all, 'description')).toEqual([
      'the title',
      'the parent task',
      'the current description',
      '1 subtask',
      'the checklist',
      '1 comment',
      "this list's fields",
      'the people and agents',
      'the tags',
    ]);
    expect(basisPhrases([{ kind: 'subtasks', count: 2 }, { kind: 'comments', count: 10 }], 'description')).toEqual(['2 subtasks', '10 comments']);
    expect(basisPhrases([{ kind: 'subtasks', count: null }, { kind: 'comments', count: null }], 'description')).toEqual(['the existing subtasks', 'the comments']);
    expect(basisPhrases([{ kind: 'title', count: null }, { kind: 'subtasks', count: 2 }], 'subtasks')).toEqual(['the title', 'the existing subtasks']);
  });
});

describe('[web-api:ai-app-adapter] the sentence for each failure', () => {
  const apiError = (init: Partial<ConstructorParameters<typeof ApiError>[0]> & Pick<ConstructorParameters<typeof ApiError>[0], 'kind' | 'status'>) => new ApiError({ traceId: TRACE, ...init });
  const kinds: readonly AiActionKind[] = ['description', 'subtasks', 'filter'];
  const NOT_DONE: Record<AiActionKind, string> = {
    description: "The description wasn't written and nothing was changed.",
    subtasks: 'No subtasks were created.',
    filter: "The filter wasn't created and nothing was changed.",
  };

  it('[web-api:ai-app-adapter] one sentence per cause, always saying what was not done, and without traceId, server message or task text', () => {
    for (const kind of kinds) {
      const notDone = NOT_DONE[kind];
      expect(aiFailureText(apiError({ kind: 'conflict', status: 409, reason: 'ai_daily_limit' }), kind)).toBe(`Today's AI spending limit was reached. ${notDone} Check the limit in Settings > AI.`);
      expect(aiFailureText(apiError({ kind: 'conflict', status: 409, reason: 'ai_too_many_calls' }), kind)).toBe(`Too many AI calls are in progress. ${notDone} Try again in a moment.`);
      expect(aiFailureText(apiError({ kind: 'conflict', status: 409, reason: 'ai_policy_local_only' }), kind)).toBe(
        `This space is local only and there's no local model set up. ${notDone} Choose a local model on the server or turn off Local only for the space.`,
      );
      expect(aiFailureText(apiError({ kind: 'rejected', status: 502, code: 'ai_failed', aiFailure: 'not_configured' }), kind)).toBe(`AI isn't set up on this server. ${notDone}`);
      expect(aiFailureText(apiError({ kind: 'rejected', status: 502, code: 'ai_failed', aiFailure: 'timeout' }), kind)).toBe(`Brain took too long to respond. ${notDone} Try again.`);
      expect(aiFailureText(apiError({ kind: 'rejected', status: 502, code: 'ai_failed', aiFailure: 'invalid_output' }), kind)).toBe(`Brain answered in a format that couldn't be used. ${notDone} Try again.`);
      for (const aiFailure of ['provider_auth', 'provider_rate_limit', 'provider_unavailable', 'provider_error'] as const) {
        expect(aiFailureText(apiError({ kind: 'rejected', status: 502, code: 'ai_failed', aiFailure }), kind)).toBe(`Brain didn't respond. ${notDone} Try again.`);
      }
      expect(aiFailureText(apiError({ kind: 'unavailable', status: 503 }), kind)).toBe(`Brain didn't respond. ${notDone} Try again.`);
      expect(aiFailureText(new TypeError('Failed to fetch'), kind)).toBe(`Brain didn't respond. ${notDone} Try again.`);
    }
    const text = aiFailureText(apiError({ kind: 'rejected', status: 502, code: 'ai_failed', aiFailure: 'provider_auth' }), 'description');
    expect(text).not.toContain(TRACE);
    expect(text).not.toContain('server.');
  });

  it('[web-api:ai-app-adapter] the texts of the failure mock are the same as in ai-store.ts, and what disappeared or is a subtask has its own sentence', () => {
    expect(aiFailureText(new TypeError('x'), 'description')).toBe("Brain didn't respond. The description wasn't written and nothing was changed. Try again.");
    expect(aiFailureText(new TypeError('x'), 'subtasks')).toBe("Brain didn't respond. No subtasks were created. Try again.");
    expect(aiFailureText(new TypeError('x'), 'filter')).toBe("Brain didn't respond. The filter wasn't created and nothing was changed. Try again.");
    expect(aiFailureText(apiError({ kind: 'not-found', status: 404 }), 'subtasks')).toBe('The task no longer exists. No subtasks were created.');
    expect(aiFailureText(apiError({ kind: 'not-found', status: 404 }), 'filter')).toBe("The list no longer exists. The filter wasn't created and nothing was changed.");
    expect(aiFailureText(apiError({ kind: 'validation', status: 422, issues: [{ path: ['path', 'task'], code: 'task_is_subtask' }] }), 'subtasks')).toBe(
      "A subtask can't have subtasks. No subtasks were created.",
    );
  });
});

describe('[web-api:ai-app-adapter] the notice for accepting the subtasks', () => {
  const describeFailure = (traceId: string | null) => (traceId === null ? 'Nothing was saved.' : `Nothing was saved. Trace ID: ${traceId}`);

  it('[web-api:ai-app-adapter] all right keeps today’s notice; partial failure says "N of M" with the error and the titles that were missing; total failure says none was created', () => {
    const titles = ['One', 'Two', 'Three'];
    expect(subtasksCreatedNotice(['One'], [{ ok: true }], describeFailure)).toEqual({ ok: true, title: 'Subtask created' });
    expect(subtasksCreatedNotice(titles, [{ ok: true }, { ok: true }, { ok: true }], describeFailure)).toEqual({ ok: true, title: '3 subtasks created' });
    expect(subtasksCreatedNotice(titles, [{ ok: true }, { ok: false, reason: 'failed', traceId: TRACE }, { ok: true }], describeFailure)).toEqual({
      ok: false,
      title: '2 of 3 subtasks were created',
      description: `Nothing was saved. Trace ID: ${TRACE} Missing: Two.`,
    });
    expect(subtasksCreatedNotice(titles, [{ ok: false, reason: 'not-found' }, { ok: false, reason: 'not-found' }, { ok: true }], describeFailure)).toEqual({
      ok: false,
      title: '1 of 3 subtasks was created',
      description: 'The task no longer exists. Missing: One; Two.',
    });
    expect(subtasksCreatedNotice(['One', 'Two'], [{ ok: true }], describeFailure)).toEqual({ ok: false, title: '1 of 2 subtasks was created', description: 'Try again. Missing: Two.' });
    expect(subtasksCreatedNotice(['One', 'Two'], [{ ok: false, reason: 'failed', traceId: null }, { ok: false, reason: 'failed', traceId: null }], describeFailure)).toEqual({
      ok: false,
      title: 'No subtasks were created',
      description: 'Nothing was saved. Missing: One; Two.',
    });
  });
});
