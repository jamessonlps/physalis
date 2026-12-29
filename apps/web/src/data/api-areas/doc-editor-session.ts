import { HocuspocusProvider } from '@hocuspocus/provider';
import { collabDocumentName, DocId, WorkspaceId } from '@physalis/contracts';
import * as Y from 'yjs';

import { collabUrl, openDocEditorSession, type DocEditorSession } from '../../api/realtime/collab';
import { PRESENCE_FIELD } from '../../api/realtime/collab-presence';

export interface EditorSessionInput {
  workspaceId: string;
  docId: string;
  onStored: () => void;
}

export function openEditorSession(input: EditorSessionInput): DocEditorSession {
  const ydoc = new Y.Doc();
  const name = collabDocumentName(WorkspaceId.parse(input.workspaceId), DocId.parse(input.docId));
  return openDocEditorSession({
    doc: ydoc,
    onStored: input.onStored,
    connect: (events) => {
      const provider = new HocuspocusProvider({
        url: collabUrl(window.location),
        name,
        document: ydoc,
        onStatus: ({ status }) => {
          events.onStatus(status);
        },
        onSynced: ({ state }) => {
          if (state) events.onSynced();
        },
        onAuthenticationFailed: ({ reason }) => {
          events.onAuthenticationFailed(reason);
        },
        onClose: ({ event }) => {
          events.onClose({ code: event.code, reason: event.reason });
        },
        onStateless: ({ payload }) => {
          events.onStateless(payload);
        },
        onAwarenessChange: ({ states }) => {
          events.onPeers(states);
        },
      });
      return {
        origin: provider,
        stop: () => {
          provider.disconnect();
        },
        publishIdentity: (identity) => {
          provider.setAwarenessField(PRESENCE_FIELD, identity);
        },
        destroy: () => {
          provider.destroy();
        },
      };
    },
  });
}
