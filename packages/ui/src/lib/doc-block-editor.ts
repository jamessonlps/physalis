import { m } from '@physalis/i18n';
import type { Doc } from 'yjs';

import { compareNames, formatList, formatTime } from '#lib/format';

export const DOC_SHARED_TYPE = 'content';

export const DOC_NODE_KEYS = {
  paragraph: 'p',
  headings: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
  blockquote: 'blockquote',
  horizontalRule: 'hr',
  codeBlock: 'code_block',
  codeLine: 'code_line',
  table: 'table',
  tableRow: 'tr',
  tableHeader: 'th',
  tableCell: 'td',
  link: 'a',
  mention: 'mention',
} as const;

export const DOC_NODE_ID_KEY = 'id';

export const DOC_NODE_ID_OPTIONS = {
  idKey: DOC_NODE_ID_KEY,
  filterInline: true,
  filterText: true,
  reuseId: true,
} as const;

export const DOC_LIST_STYLES = { bulleted: 'disc', numbered: 'decimal', todo: 'todo' } as const;

export interface DocBlockStatus {
  connection: 'connecting' | 'connected' | 'disconnected';
  synced: boolean;
  saved: boolean;
  savedAt: string | null;
}

export type DocBlockLockReason = 'schema_outdated' | 'schema_unsupported' | 'too_big' | 'forbidden';

export interface DocMentionCandidate {
  ref: string;
  title: string;
}

export interface DocPeer {
  id: string;
  name: string;
  self: boolean;
}

export interface DocScreenEditor {
  ydoc: Doc;
  status: DocBlockStatus;
  lock?: DocBlockLockReason | null;
  mentionCandidates?: DocMentionCandidate[];
  onMentionQueryChange?: (query: string) => void;
  onReload?: () => void;
  peers?: DocPeer[];
}

export type DocBlockIndicatorKind = 'offline' | 'connecting' | 'syncing' | 'synced' | 'saved';

export interface DocBlockIndicator {
  kind: DocBlockIndicatorKind;
  label: string;
}

export function docBlockIndicator(status: DocBlockStatus): DocBlockIndicator {
  if (status.connection === 'disconnected') return { kind: 'offline', label: m.docs.statusOffline };
  if (status.connection === 'connecting') return { kind: 'connecting', label: m.docs.statusConnecting };
  if (!status.synced) return { kind: 'syncing', label: m.docs.statusSyncing };
  if (!status.saved) return { kind: 'synced', label: m.docs.statusSynced };
  return { kind: 'saved', label: status.savedAt === null ? m.docs.statusSaved : m.docs.statusSavedAt({ time: formatTime(status.savedAt) }) };
}

const DOC_MENTION_REF = /^(TASK|DOC)-[1-9][0-9]*$/;

export function isDocMentionRef(value: string): boolean {
  return DOC_MENTION_REF.test(value);
}

export type DocMentionNode = {
  type: typeof DOC_NODE_KEYS.mention;
  value: string;
  children: [{ text: '' }];
};

export function docMentionNode(ref: string): DocMentionNode {
  if (!isDocMentionRef(ref)) throw new RangeError(m.docs.mentionRefInvalid);
  return { type: DOC_NODE_KEYS.mention, value: ref, children: [{ text: '' }] };
}

const SAFE_LINK_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:']);

export function safeDocLink(url: string): string | null {
  const trimmed = url.trim();
  if (trimmed === '') return null;
  try {
    return SAFE_LINK_PROTOCOLS.has(new URL(trimmed).protocol) ? trimmed : null;
  } catch {
    return null;
  }
}

export function docPeersInOrder(peers: readonly DocPeer[]): DocPeer[] {
  const others = peers.filter((peer) => !peer.self).sort((a, b) => compareNames(a.name, b.name));
  return [...others, ...peers.filter((peer) => peer.self)];
}

export function docPeersSentence(peers: readonly DocPeer[]): string | null {
  const ordered = docPeersInOrder(peers);
  if (ordered.length === 0) return null;
  if (ordered.length === 1 && ordered[0]?.self === true) return m.docs.selfOnlyPeer;
  const list = formatList(ordered.map((peer) => (peer.self ? m.docs.selfInOtherTab : peer.name)));
  return m.docs.peers({ list: `${list.charAt(0).toUpperCase()}${list.slice(1)}`, count: ordered.length });
}
