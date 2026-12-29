import { LINK_CANDIDATES_QUERY_MAX, MENTION_CANDIDATES_PER_KIND_MAX } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { toDocMentionCandidate } from '../realtime/collab-mention';
import { fetchMentionCandidates, MENTION_CANDIDATES_LIMIT, mentionQuery } from './mention-candidates';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const DOC_A = '00000000-0000-4000-8000-0000000009a1';
const TASK_A = '00000000-0000-4000-8000-000000000101';
const TODO = '00000000-0000-4000-8000-0000000000d1';

const DOC = { kind: 'doc', id: DOC_A, ref: 'DOC-3', title: 'Plan', location: { kind: 'list', id: LIST } };
const TASK = { kind: 'task', id: TASK_A, ref: 'TASK-7', title: 'Paint', listId: LIST, statusId: TODO, statusGroup: 'not_started' };

function recordingClient(...replies: Response[]) {
  const urls: string[] = [];
  const api = createApiClient({
    wait: () => Promise.resolve(),
    maxWriteAttempts: 1,
    fetch: (input) => {
      urls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      const reply = replies.shift();
      return reply === undefined ? Promise.reject(new Error('request beyond what was expected')) : Promise.resolve(reply);
    },
  });
  return { api, urls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe('[web:mention-candidates-endpoint] the candidates of a mention', () => {
  it('[web:mention-candidates-endpoint] asks for the kinds as a comma list and the largest page, and validates the answer', async () => {
    const { api, urls } = recordingClient(json(200, { items: [DOC, TASK] }), json(200, { items: [{ kind: 'doc' }] }));

    const items = await fetchMentionCandidates(api, WS, 'plan', ['doc', 'task']);
    await expect(fetchMentionCandidates(api, WS, 'plan', ['doc'])).rejects.toBeInstanceOf(ApiError);

    expect(items.map((item) => item.ref)).toEqual(['DOC-3', 'TASK-7']);
    expect(MENTION_CANDIDATES_LIMIT).toBe(MENTION_CANDIDATES_PER_KIND_MAX);
    expect(urls[0]).toBe(`/api/workspaces/${WS}/mention-candidates?q=plan&kinds=doc%2Ctask&limit=${String(MENTION_CANDIDATES_PER_KIND_MAX)}`);
  });

  it('[web:mention-candidates-endpoint] an empty or blank term is not sent, and a long one is cut at the contract limit', async () => {
    const { api, urls } = recordingClient(json(200, { items: [] }), json(200, { items: [] }), json(200, { items: [] }));

    await fetchMentionCandidates(api, WS, '', ['doc']);
    await fetchMentionCandidates(api, WS, '   ', ['task']);
    await fetchMentionCandidates(api, WS, ` ${'a'.repeat(LINK_CANDIDATES_QUERY_MAX + 20)} `, ['doc']);

    expect(urls[0]).toBe(`/api/workspaces/${WS}/mention-candidates?kinds=doc&limit=20`);
    expect(urls[1]).toBe(`/api/workspaces/${WS}/mention-candidates?kinds=task&limit=20`);
    expect(urls[2]).toContain(`q=${'a'.repeat(LINK_CANDIDATES_QUERY_MAX)}&`);
    expect(mentionQuery('  x ')).toBe('x');
    expect(mentionQuery(' ')).toBeNull();
  });

  it('[web:mention-candidates-endpoint] [web-api:collaboration-mention] the server items become the editor candidates, with "Untitled" for an untitled doc', async () => {
    const { api } = recordingClient(json(200, { items: [{ ...DOC, title: '' }, TASK] }));
    const items = await fetchMentionCandidates(api, WS, '', ['task', 'doc']);
    expect(items.map(toDocMentionCandidate)).toEqual([
      { ref: 'DOC-3', title: 'Untitled' },
      { ref: 'TASK-7', title: 'Paint' },
    ]);
  });
});
