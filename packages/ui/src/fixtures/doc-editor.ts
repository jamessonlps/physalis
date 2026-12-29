import type { Descendant } from 'platejs';
import { applyUpdate, Doc, encodeStateAsUpdate } from 'yjs';

import { seedDocYDoc } from '../domain/doc-block-editor/editor';
import type { DocBlockStatus, DocMentionCandidate, DocPeer } from '#lib/doc-block-editor';

export function docYDocFrom(nodes: readonly Descendant[]): Doc {
  return seedDocYDoc(nodes);
}

export function linkedDocPair(nodes: readonly Descendant[]): [Doc, Doc] {
  const first = docYDocFrom(nodes);
  const second = new Doc();
  applyUpdate(second, encodeStateAsUpdate(first), 'other-tab');
  first.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'other-tab') applyUpdate(second, update, 'other-tab');
  });
  second.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'other-tab') applyUpdate(first, update, 'other-tab');
  });
  return [first, second];
}

const text = (value: string, marks: Record<string, true> = {}): Descendant => ({ text: value, ...marks });
const paragraph = (...children: Descendant[]): Descendant => ({ type: 'p', children });

export const emptyDocBlocks: Descendant[] = [paragraph(text(''))];

export const sampleDocBlocks: Descendant[] = [
  { type: 'h1', children: [text('Hybrid search: decisions')] },
  paragraph(
    text('Search combines text and vectors. The work is in '),
    { type: 'mention', value: 'TASK-118', children: [text('')] },
    text(', and the context stays in '),
    { type: 'mention', value: 'DOC-3', children: [text('')] },
    text('. See also the '),
    { type: 'a', url: 'https://www.postgresql.org/docs/', children: [text('Postgres documentation')] },
    text(' and the '),
    text('ranking', { bold: true }),
    text(' by '),
    text('relevance', { italic: true }),
    text(' ('),
    text('RRF', { code: true }),
    text(').'),
  ),
  { type: 'h2', children: [text('What goes in')] },
  { type: 'p', indent: 1, listStyleType: 'disc', children: [text('Search by word with weights for title and body')] },
  { type: 'p', indent: 2, listStyleType: 'disc', children: [text('Title weighs more than the body')] },
  { type: 'p', indent: 1, listStyleType: 'disc', children: [text('Search by meaning in doc passages')] },
  { type: 'h3', children: [text('Delivery order')] },
  { type: 'p', indent: 1, listStyleType: 'decimal', children: [text('Text index')] },
  { type: 'p', indent: 1, listStyleType: 'decimal', listStart: 2, children: [text('Vectors of the passages')] },
  { type: 'p', indent: 1, listStyleType: 'decimal', listStart: 3, children: [text('Fusion of the two rankings')] },
  { type: 'p', indent: 1, listStyleType: 'todo', checked: true, children: [text('Choose the vector model')] },
  { type: 'p', indent: 1, listStyleType: 'todo', checked: false, listStart: 2, children: [text('Measure latency with 10k docs')] },
  { type: 'blockquote', children: [paragraph(text('Search that finds what the person meant, not just what they typed.'))] },
  {
    type: 'code_block',
    lang: 'ts',
    children: [
      { type: 'code_line', children: [text('const rank = (text: number, vector: number) =>')] },
      { type: 'code_line', children: [text('  1 / (60 + text) + 1 / (60 + vector);')] },
    ],
  },
  { type: 'h2', children: [text('Comparison')] },
  {
    type: 'table',
    children: [
      {
        type: 'tr',
        children: [
          { type: 'th', children: [paragraph(text('Approach'))] },
          { type: 'th', children: [paragraph(text('Latency'))] },
          { type: 'th', children: [paragraph(text('Hit rate'))] },
        ],
      },
      {
        type: 'tr',
        children: [
          { type: 'td', children: [paragraph(text('Text only'))] },
          { type: 'td', children: [paragraph(text('12 ms'))] },
          { type: 'td', children: [paragraph(text('Medium'))] },
        ],
      },
      {
        type: 'tr',
        children: [
          { type: 'td', children: [paragraph(text('Text and vectors'))] },
          { type: 'td', children: [paragraph(text('38 ms'))] },
          { type: 'td', children: [paragraph(text('Highest'))] },
        ],
      },
    ],
  },
  paragraph(text('Next step: decide the weight of each ranking with the team.')),
];

export const sampleAgentParagraph: Descendant = paragraph(text('Claude Code: draft of the cost section, under review.'));

export const sampleMentionCandidates: DocMentionCandidate[] = [
  { ref: 'TASK-118', title: 'Implement hybrid search' },
  { ref: 'TASK-121', title: 'Measure search latency' },
  { ref: 'TASK-124', title: 'Choose the vector model' },
  { ref: 'DOC-3', title: 'MCP server guide' },
  { ref: 'DOC-7', title: 'Architecture meeting of Oct 27, 2026' },
];

const SAVED_AT = '2026-10-27T14:32:00-03:00';

export const docStatusConnecting: DocBlockStatus = { connection: 'connecting', synced: false, saved: false, savedAt: null };
export const docStatusSyncing: DocBlockStatus = { connection: 'connected', synced: false, saved: false, savedAt: null };
export const docStatusSaving: DocBlockStatus = { connection: 'connected', synced: true, saved: false, savedAt: null };
export const docStatusSaved: DocBlockStatus = { connection: 'connected', synced: true, saved: true, savedAt: SAVED_AT };
export const docStatusOffline: DocBlockStatus = { connection: 'disconnected', synced: true, saved: false, savedAt: SAVED_AT };

export const sampleDocPeers: DocPeer[] = [
  { id: 'peer-bruno', name: 'Bruno Lima', self: false },
  { id: 'peer-ana', name: 'Ana Souza', self: false },
  { id: 'peer-you', name: 'John', self: true },
];
