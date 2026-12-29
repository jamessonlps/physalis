import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { openDocEditorSession, type CollabTransport, type DocEditorSession } from '../api/realtime/collab';
import { ApiError } from '../api/core/errors';
import { queryKeys } from '../api/query-keys/index';
import { signOutWith } from './api-areas/session';
import { docSessions } from './doc-sessions';
import { createAppQueryClient } from './query-client';

function openInPool(key: string) {
  const calls = { destroy: 0 };
  const transport: CollabTransport = {
    origin: Symbol('provider'),
    stop: () => undefined,
    publishIdentity: () => undefined,
    destroy: () => {
      calls.destroy += 1;
    },
  };
  const session = docSessions.acquire(key, (): DocEditorSession => openDocEditorSession({ doc: new Y.Doc(), connect: () => transport, onStored: () => undefined }));
  return { session, calls };
}

async function screenAndBackground() {
  const onScreen = openInPool('ws:doc-screen');
  const background = openInPool('ws:doc-bottom');
  background.session.doc.getText('t').insert(0, 'not confirmed yet');
  docSessions.release(background.session);
  await Promise.resolve();
  await Promise.resolve();
  expect(background.calls.destroy).toBe(0);
  expect(docSessions.size()).toBe(2);
  return { onScreen, background };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => {
  docSessions.closeAll();
  vi.unstubAllGlobals();
});

describe('[web-api:sessions-closed-at-session-end] the end of the person’s session closes all the doc sessions', () => {
  it('[web-api:sessions-closed-at-session-end] the 401 that ends the session destroys the sessions, including the one waiting in the background; the 5xx does not', async () => {
    const { onScreen, background } = await screenAndBackground();
    const client = createAppQueryClient(() => undefined, () => undefined);
    client.setQueryData(queryKeys.me, { id: 'me' });

    await client.query({ queryKey: ['fails'], queryFn: () => Promise.reject(new ApiError({ kind: 'unavailable', status: 503, traceId: null })), retry: false }).catch(() => undefined);
    expect(docSessions.size()).toBe(2);

    await client.query({ queryKey: ['expires'], queryFn: () => Promise.reject(new ApiError({ kind: 'unauthenticated', status: 401, traceId: null })), retry: false }).catch(() => undefined);

    expect(onScreen.calls.destroy).toBe(1);
    expect(background.calls.destroy).toBe(1);
    expect(background.session.doc.isDestroyed).toBe(true);
    expect(docSessions.size()).toBe(0);
    client.clear();
  });

  it('[web-api:sessions-closed-at-session-end] signing out destroys the sessions, including the one waiting in the background; a sign-out that failed (API down) does not', async () => {
    const { onScreen, background } = await screenAndBackground();
    const queryClient = new QueryClient();
    vi.stubGlobal('fetch', () => Promise.resolve(json(503, { error: { code: 'unavailable', message: 'outside', traceId: '4bf92f3577b34da6a3ce929d0e0e4736' } })));

    expect(await signOutWith(queryClient)).toBe('unavailable');
    expect(docSessions.size()).toBe(2);

    vi.stubGlobal('fetch', () => Promise.resolve(new Response(null, { status: 204 })));
    expect(await signOutWith(queryClient)).toBe('ok');

    expect(onScreen.calls.destroy).toBe(1);
    expect(background.calls.destroy).toBe(1);
    expect(docSessions.size()).toBe(0);
  });
});
