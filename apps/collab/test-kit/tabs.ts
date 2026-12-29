import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { DOC_EDITOR_SCHEMA_VERSION, SESSION_COOKIE_NAME, collabDocumentName, type DocId, type WorkspaceId } from '@physalis/contracts';
import WebSocket from 'ws';
import * as Y from 'yjs';

export const ORIGIN = 'http://localhost:5173';

export interface TabOptions {
  readonly port: number;
  readonly doc: { readonly workspaceId: WorkspaceId; readonly docItemId: DocId };
  readonly token?: string;
  readonly origin?: string;
  readonly schema?: string | null;
  readonly name?: string;
}

export interface Tab {
  readonly provider: HocuspocusProvider;
  readonly socket: HocuspocusProviderWebsocket;
  readonly document: Y.Doc;
  readonly stateless: string[];
  readonly synced: Promise<void>;
  readonly denied: Promise<string>;
  readonly closed: Promise<string>;
  destroy(): void;
}

export function openTab(options: TabOptions): Tab {
  const headers: Record<string, string> = { Origin: options.origin ?? ORIGIN };
  if (options.token !== undefined) headers['Cookie'] = `other=1; ${SESSION_COOKIE_NAME}=${options.token}`;
  class HeaderSocket extends WebSocket {
    constructor(address: string) {
      super(address, { headers });
    }
  }
  const schema = options.schema === undefined ? `?schema=${String(DOC_EDITOR_SCHEMA_VERSION)}` : options.schema === null ? '' : `?schema=${options.schema}`;
  const socket = new HocuspocusProviderWebsocket({
    url: `ws://127.0.0.1:${String(options.port)}/collab${schema}`,
    WebSocketPolyfill: HeaderSocket,
    delay: 50,
    minDelay: 20,
    maxDelay: 200,
  });
  const document = new Y.Doc();
  const stateless: string[] = [];
  let onSynced: () => void = () => undefined;
  let onDenied: (reason: string) => void = () => undefined;
  let onClosed: (reason: string) => void = () => undefined;
  const synced = new Promise<void>((resolve) => (onSynced = resolve));
  const denied = new Promise<string>((resolve) => (onDenied = resolve));
  const closed = new Promise<string>((resolve) => (onClosed = resolve));
  const provider = new HocuspocusProvider({
    websocketProvider: socket,
    name: options.name ?? collabDocumentName(options.doc.workspaceId, options.doc.docItemId),
    document,
    onSynced: () => {
      onSynced();
    },
    onStateless: ({ payload }) => {
      stateless.push(payload);
    },
    onAuthenticationFailed: ({ reason }) => {
      onDenied(reason);
    },
    onClose: ({ event }) => {
      onClosed(event.reason);
    },
  });
  provider.attach();
  return {
    provider,
    socket,
    document,
    stateless,
    synced,
    denied,
    closed,
    destroy: () => {
      provider.destroy();
      socket.destroy();
      document.destroy();
    },
  };
}

export async function until(condition: () => boolean | Promise<boolean>, description: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`did not happen in time: ${description}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
