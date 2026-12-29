import { it, expect, describe } from 'vitest';
import type { FilterGroup } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { ApiError, isRetryable } from '../core/errors';
import { NO_NEW_SUBTASKS_TEXT, FILTER_NOT_UNDERSTOOD_TEXT } from '../presenters/ai-actions';
import { generateDescription, generateSubtasks, generateFilter } from './ai-actions';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const LIST = '00000000-0000-4000-8000-0000000000b1';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

interface Call {
  method: string;
  url: string;
  body: unknown;
  signal: AbortSignal | null;
}

function recordingClient(...replies: (Response | Error)[]) {
  const calls: Call[] = [];
  const api = createApiClient({
    createKey: () => 'key-1',
    wait: () => Promise.resolve(),
    fetch: (input, init) => {
      calls.push({
        method: init?.method ?? 'GET',
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        signal: init?.signal ?? null,
      });
      const reply = replies.shift();
      if (reply === undefined) return Promise.reject(new Error('request beyond what was expected'));
      return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
    },
  });
  return { api, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const errorBody = (code: string, details: Record<string, unknown> = {}) => ({ error: { code, message: 'Server text.', traceId: TRACE, details } });

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('should reject');
}

const FILTER: FilterGroup = {
  kind: 'group',
  id: '6f1f6c0e-6b0b-4a1a-9a52-0d4b0f6f7a01',
  combinator: 'and',
  children: [{ kind: 'condition', id: '6f1f6c0e-6b0b-4a1a-9a52-0d4b0f6f7a02', field: 'priority', operator: 'in', value: ['urgent'] }],
};
const ORIGIN = { provider: 'fake', model: 'fake-chat' };

describe('[web-api:ai-app-adapter] the three AI actions through the API', () => {
  it('[web-api:ai-app-adapter] the description makes a POST with an empty body on the task route (id or ref) and brings the Markdown with what the Brain read, in sentences', async () => {
    const preview = { markdown: '## Description\nText.', basis: [{ kind: 'title', count: null }, { kind: 'parent', count: null }, { kind: 'subtasks', count: 3 }, { kind: 'comments', count: 2 }], ...ORIGIN };
    const { api, calls } = recordingClient(json(200, preview), json(200, preview));
    const controller = new AbortController();

    const byId = await generateDescription(api, WS, 'a1b2', controller.signal);
    const byRef = await generateDescription(api, WS, 'TASK-12');

    expect(byId).toEqual({ kind: 'ready', result: '## Description\nText.', basis: ['the title', 'the parent task', '3 subtasks', '2 comments'] });
    expect(byRef.kind).toBe('ready');
    expect(calls.map((call) => [call.method, call.url, call.body])).toEqual([
      ['POST', `/api/workspaces/${WS}/tasks/a1b2/ai/description`, {}],
      ['POST', `/api/workspaces/${WS}/tasks/TASK-12/ai/description`, {}],
    ]);
    expect(calls[0]?.signal).not.toBeNull();
  });

  it('[web-api:ai-app-adapter] the subtasks bring the titles; the empty list is the mock’s text, and a response with an extra field is refused', async () => {
    const full = { titles: ['Reproduce the error', 'Write the test'], basis: [{ kind: 'title', count: null }, { kind: 'subtasks', count: 2 }], ...ORIGIN };
    const empty = { titles: [], basis: [{ kind: 'title', count: null }], ...ORIGIN };
    const { api, calls } = recordingClient(json(200, full), json(200, empty), json(200, { ...full, extra: true }));

    expect(await generateSubtasks(api, WS, 'TASK-1')).toEqual({ kind: 'ready', result: ['Reproduce the error', 'Write the test'], basis: ['the title', 'the existing subtasks'] });
    expect(await generateSubtasks(api, WS, 'TASK-1')).toEqual({ kind: 'empty', message: "Brain didn't find new subtasks beyond the existing ones." });
    expect(NO_NEW_SUBTASKS_TEXT).toBe("Brain didn't find new subtasks beyond the existing ones.");
    expect(await rejectionOf(generateSubtasks(api, WS, 'TASK-1'))).toMatchObject({ kind: 'invalid-response' });
    expect(calls[0]).toMatchObject({ method: 'POST', url: `/api/workspaces/${WS}/tasks/TASK-1/ai/subtasks`, body: {} });
  });

  it('[web-api:ai-app-adapter] the filter takes the trimmed sentence and the `today`, and brings the group; `filter: null` is the mock’s "didn\'t understand" text', async () => {
    const found = { filter: FILTER, basis: [{ kind: 'fields', count: 0 }, { kind: 'people', count: 2 }, { kind: 'tags', count: 1 }], ...ORIGIN };
    const none = { filter: null, basis: [{ kind: 'fields', count: 0 }], ...ORIGIN };
    const { api, calls } = recordingClient(json(200, found), json(200, none));

    expect(await generateFilter(api, WS, LIST, '  urgent tasks with no assignee  ', '2026-11-19')).toEqual({
      kind: 'ready',
      result: FILTER,
      basis: ["this list's fields", 'the people and agents', 'the tags'],
    });
    expect(await generateFilter(api, WS, LIST, 'asdf', '2026-11-19')).toEqual({
      kind: 'empty',
      message: 'Brain didn\'t understand the filter. Mention priority, due date, assignee, type, or tag, such as "urgent with no assignee".',
    });
    expect(FILTER_NOT_UNDERSTOOD_TEXT).toContain('urgent with no assignee');
    expect(calls.map((call) => [call.method, call.url, call.body])).toEqual([
      ['POST', `/api/workspaces/${WS}/lists/${LIST}/ai/filter`, { phrase: 'urgent tasks with no assignee', today: '2026-11-19' }],
      ['POST', `/api/workspaces/${WS}/lists/${LIST}/ai/filter`, { phrase: 'asdf', today: '2026-11-19' }],
    ]);
  });

  it('[web-api:ai-app-adapter] ai_failed is not repeated (a single call to fetch), becomes an ApiError without being "server unavailable" and keeps the reason; the 503 is not repeated either, because each attempt would be a new spend', async () => {
    const failed = recordingClient(json(502, errorBody('ai_failed', { aiFailure: 'provider_unavailable' })));

    const error = await rejectionOf(generateDescription(failed.api, WS, 'TASK-1'));

    expect(failed.calls).toHaveLength(1);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'rejected', status: 502, code: 'ai_failed', aiFailure: 'provider_unavailable', traceId: TRACE });
    expect(isRetryable(error)).toBe(false);
    const down = recordingClient(json(503, errorBody('unavailable')), json(503, errorBody('unavailable')), json(503, errorBody('unavailable')));
    await rejectionOf(generateSubtasks(down.api, WS, 'TASK-1'));
    expect(down.calls).toHaveLength(1);
    const unreachable = recordingClient(new TypeError('network'), json(503, errorBody('unavailable')), json(503, errorBody('unavailable')));
    await rejectionOf(generateFilter(unreachable.api, WS, LIST, 'urgent', '2026-11-19'));
    expect(unreachable.calls).toHaveLength(1);
  });

  it('[web-api:ai-app-adapter] the request aborted by whoever asked is not an API failure: the rejection is the abort’s, and nothing is retried', async () => {
    const abort = new DOMException('Aborted', 'AbortError');
    const { api, calls } = recordingClient(abort);
    const controller = new AbortController();
    controller.abort();

    const error = await rejectionOf(generateFilter(api, WS, LIST, 'x', '2026-11-19', controller.signal));

    expect(error).toBe(abort);
    expect(calls).toHaveLength(1);
  });
});
