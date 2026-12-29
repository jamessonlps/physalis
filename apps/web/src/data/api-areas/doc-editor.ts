import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DocBlockLockReason, DocMentionCandidate, DocPeer, DocScreenEditor } from '@physalis/ui';
import { useCallback, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';

import { toDocMentionCandidate } from '../../api/realtime/collab-mention';
import { publishedIdentity } from '../../api/realtime/collab-presence';
import { fetchDoc } from '../../api/endpoints/docs';
import { fetchMentionCandidates } from '../../api/endpoints/mention-candidates';
import { referenceKeys } from '../../api/query-keys/item-references';
import { queryKeys } from '../../api/query-keys/index';
import { docSessions } from '../doc-sessions';
import type { DataHooks } from '../hook-types';
import { api } from '../source';
import { useActiveWorkspaceId, useMe } from './shared';

const MENTION_KINDS = ['task', 'doc'] as const;

export const MENTION_DEBOUNCE_MS = 200;

type SessionModule = typeof import('./doc-editor-session');
type OpenedSession = ReturnType<SessionModule['openEditorSession']>;
type EditorState = DocScreenEditor['status'] & { lock: DocBlockLockReason | null; peers: DocPeer[] };

const IDLE_STATE: EditorState = { connection: 'connecting', synced: false, saved: false, savedAt: null, lock: null, peers: [] };
const IDLE_SOURCE = { subscribe: () => () => undefined, snapshot: () => IDLE_STATE };

let loadedSessionModule: SessionModule | null = null;

function loadSessionModule(): Promise<SessionModule> {
  return import('./doc-editor-session').then((module) => {
    loadedSessionModule = module;
    return module;
  });
}

function useSessionModule(): SessionModule | null {
  const [loaded, setLoaded] = useState<SessionModule | null>(loadedSessionModule);
  useEffect(() => {
    if (loaded !== null) return;
    let cancelled = false;
    void loadSessionModule().then((module) => {
      if (!cancelled) setLoaded(module);
    });
    return () => {
      cancelled = true;
    };
  }, [loaded]);
  return loaded;
}

function useDelayed(value: string, delayMs: number): string {
  const [delayed, setDelayed] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => {
      setDelayed(value);
    }, delayMs);
    return () => {
      clearTimeout(timer);
    };
  }, [value, delayMs]);
  return delayed;
}

export const docEditorHooks: Pick<DataHooks, 'useDocEditor'> = {
  useDocEditor: (ref) => {
    const workspaceId = useActiveWorkspaceId();
    const queryClient = useQueryClient();
    const doc = useQuery({
      queryKey: queryKeys.doc(workspaceId ?? '', ref),
      queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchDoc(api, workspaceId, ref, signal),
      select: (found) => found?.id ?? null,
    });
    const docId = doc.data ?? null;
    const me = useMe();
    const identity = me.data ? publishedIdentity(me.data) : null;
    const identityId = identity?.id ?? null;
    const identityName = identity?.name ?? null;
    const sessionModule = useSessionModule();
    const [opened, setOpened] = useState<OpenedSession | null>(null);

    useLayoutEffect(() => {
      if (sessionModule === null || workspaceId === null || docId === null) return;
      const session = docSessions.acquire(`${workspaceId}:${docId}`, () =>
        sessionModule.openEditorSession({
          workspaceId,
          docId,
          onStored: () => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.doc(workspaceId, ref), refetchType: 'all' });
          },
        }),
      );
      setOpened(session);
      return () => {
        docSessions.release(session);
        setOpened(null);
      };
    }, [sessionModule, workspaceId, docId, ref, queryClient]);

    useEffect(() => {
      if (opened === null) return;
      opened.session.publishIdentity(identityId === null || identityName === null ? null : { id: identityId, name: identityName });
    }, [opened, identityId, identityName]);

    const source = opened?.session ?? IDLE_SOURCE;
    const state = useSyncExternalStore(source.subscribe, source.snapshot);

    const [rawQuery, setRawQuery] = useState<string | null>(null);
    const query = useDelayed(rawQuery ?? '', MENTION_DEBOUNCE_MS);
    const mentionOpen = rawQuery !== null;
    const mentions = useQuery({
      queryKey: referenceKeys.mentionCandidates(workspaceId ?? '', query, MENTION_KINDS),
      queryFn:
        workspaceId === null || !mentionOpen ? skipToken : ({ signal }) => fetchMentionCandidates(api, workspaceId, query, MENTION_KINDS, signal),
      placeholderData: (previous) => previous,
      meta: { routeOnError: false },
    });
    const candidates = useMemo<DocMentionCandidate[]>(() => (mentions.data ?? []).map(toDocMentionCandidate), [mentions.data]);
    const onMentionQueryChange = useCallback((next: string) => {
      setRawQuery(next);
    }, []);

    return useMemo<DocScreenEditor | null>(
      () =>
        opened === null
          ? null
          : {
              ydoc: opened.doc,
              status: { connection: state.connection, synced: state.synced, saved: state.saved, savedAt: state.savedAt },
              lock: state.lock,
              mentionCandidates: candidates,
              onMentionQueryChange,
              peers: state.peers,
              onReload: () => {
                window.location.reload();
              },
            },
      [opened, state, candidates, onMentionQueryChange],
    );
  },
};
