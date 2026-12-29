import { it, expect, describe } from 'vitest';
import { UndoAgentSessionPreview } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { fetchUndoPreview, applyUndo } from './undo';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const SESSION = '00000000-0000-4000-8000-000000000301';

function task(n: number, effect: string, reason: string) {
  return {
    itemId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    ref: `TASK-${String(n)}`,
    title: `Task ${String(n)}`,
    effect,
    reason,
    detail: null,
  };
}

function preview(items: ReturnType<typeof task>[], alreadyUndone = 0, extra: { comments?: unknown[]; docs?: unknown[]; containers?: unknown[]; renames?: unknown[] } = {}) {
  return UndoAgentSessionPreview.parse({
    sessionId: SESSION,
    items,
    comments: extra.comments ?? [],
    docs: extra.docs ?? [],
    containers: extra.containers ?? [],
    renames: extra.renames ?? [],
    moves: [],
    alreadyUndone,
  });
}

const ALL_CASES = [
  task(1, 'archive', 'created_by_session'),
  task(2, 'restore', 'changed_by_session'),
  task(3, 'preserve', 'changed_after_session'),
  task(4, 'conflict', 'child_created_after'),
  task(5, 'conflict', 'child_kept'),
  task(6, 'conflict', 'dates_out_of_order'),
];

function recorder(response: Response) {
  const seen: { url: string; method: string; key: string | null; body: unknown }[] = [];
  const api = createApiClient({
    wait: () => Promise.resolve(),
    fetch: (input, init) => {
      seen.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        method: init?.method ?? 'GET',
        key: new Headers(init?.headers).get('Idempotency-Key'),
        body: init?.body,
      });
      return Promise.resolve(response.clone());
    },
  });
  return { api, seen };
}

describe('undo import', () => {
  it('the preview is a GET that writes nothing, and the application is a POST with no body and an Idempotency-Key', async () => {
    const body = JSON.stringify(preview(ALL_CASES));
    const read = recorder(new Response(body, { status: 200 }));
    const write = recorder(new Response(body, { status: 200 }));

    expect((await fetchUndoPreview(read.api, WS, SESSION)).items).toHaveLength(6);
    expect((await applyUndo(write.api, WS, SESSION)).items).toHaveLength(6);

    expect(read.seen).toEqual([{ url: `/api/workspaces/${WS}/agent-sessions/${SESSION}/undo`, method: 'GET', key: null, body: undefined }]);
    expect(write.seen[0]).toMatchObject({ url: `/api/workspaces/${WS}/agent-sessions/${SESSION}/undo`, method: 'POST', body: undefined });
    expect(write.seen[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('a preview with an effect or reason the contract does not know does not reach the screen', async () => {
    const { api } = recorder(new Response(JSON.stringify({ ...preview([]), items: [task(1, 'delete', 'created_by_session')] }), { status: 200 }));

    await expect(fetchUndoPreview(api, WS, SESSION)).rejects.toMatchObject({ kind: 'invalid-response' });
  });
});

describe('[web-api:undo-with-docs] undo with docs', () => {

  it('[web-api:undo-with-docs] the API response without the docs field does not reach the screen', async () => {
    const withoutDocs = { sessionId: SESSION, items: [], comments: [], containers: [], renames: [], moves: [], alreadyUndone: 0 };
    const { api } = recorder(new Response(JSON.stringify(withoutDocs), { status: 200 }));

    await expect(fetchUndoPreview(api, WS, SESSION)).rejects.toMatchObject({ kind: 'invalid-response' });
  });
});
