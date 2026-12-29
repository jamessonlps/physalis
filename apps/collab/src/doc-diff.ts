import {
  DOC_MAX_BYTES,
  applySingleDocTextEdit,
  normalizeDocText,
  utf8Bytes,
  type DocBlockDigest,
  type DocEditPayload,
  type DocMarkdownEditOutcome,
} from '@physalis/contracts';
import { computeBlockDiff, shortBlockFingerprint, type BlockDiff, type BlockDiffHunk, type CollabVersionContent } from '@physalis/core';
import { slateNodesToInsertDelta } from '@slate-yjs/core';
import { ElementApi, type Descendant, type TElement, type TText, type Value } from 'platejs';
import * as Y from 'yjs';
import { blockIdsOf, withUniqueBlockIds } from './block-ids.ts';
import { InvalidContentError, markdownToValue, mentionRef, readValue, valueToMarkdown } from './projections.ts';
import { NODE_KEYS, SHARED_TYPE } from './schema.ts';

function canonicalMarkdownFragment(fragment: string): string {
  const blocks = markdownToValue(fragment);
  if (blocks.length === 0) return '';
  return normalizeDocText(valueToMarkdown(blocks)).replace(/\n$/, '');
}

export function resolveDocEditMarkdown(liveMd: string, payload: DocEditPayload): DocMarkdownEditOutcome {
  if (payload.mode === 'replace_doc') {
    if (utf8Bytes(payload.contentMd) > DOC_MAX_BYTES) return { ok: false, code: 'too_big' };
    return { ok: true, markdown: payload.contentMd };
  }
  let text = normalizeDocText(liveMd);
  for (const [index, edit] of payload.edits.entries()) {
    let step = applySingleDocTextEdit(text, edit);
    if (!step.ok && step.code === 'text_not_found') {
      const canonicalOld = canonicalMarkdownFragment(edit.oldText);
      if (canonicalOld !== '' && canonicalOld !== edit.oldText) {
        step = applySingleDocTextEdit(text, { ...edit, oldText: canonicalOld });
      }
    }
    if (!step.ok) return { ok: false, code: step.code, editIndex: index };
    text = step.markdown;
    if (utf8Bytes(text) > DOC_MAX_BYTES) return { ok: false, code: 'too_big', editIndex: index };
  }
  return { ok: true, markdown: text };
}

export function editBlocks(nextMarkdown: string): Value {
  if (nextMarkdown.trim() === '') return [];
  const value = markdownToValue(nextMarkdown);
  if (value.length === 0) throw new InvalidContentError();
  return value;
}

export function blockFingerprint(block: TElement): string {
  const meta = {
    type: block['type'],
    indent: block['indent'] ?? null,
    listStyleType: block['listStyleType'] ?? null,
    checked: block['checked'] ?? null,
    lang: block['lang'] ?? null,
  };
  return `${JSON.stringify(meta)}\0${normalizeDocText(valueToMarkdown([block]))}`;
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

function refIndex(text: string, ref: string): number {
  let at = text.indexOf(ref);
  while (at !== -1) {
    const before = text[at - 1];
    const after = text[at + ref.length];
    if ((before === undefined || !WORD_CHAR.test(before)) && (after === undefined || !WORD_CHAR.test(after))) return at;
    at = text.indexOf(ref, at + 1);
  }
  return -1;
}

function mentionsOf(blocks: Value): Map<string, TElement[]> {
  const pool = new Map<string, TElement[]>();
  const visit = (node: Descendant): void => {
    if (!ElementApi.isElement(node)) return;
    if (node.type === NODE_KEYS.mention) {
      const ref = mentionRef(node);
      if (ref !== '') pool.set(ref, [...(pool.get(ref) ?? []), node]);
      return;
    }
    node.children.forEach(visit);
  };
  blocks.forEach(visit);
  return pool;
}

const NO_MENTION_INSIDE: ReadonlySet<unknown> = new Set([NODE_KEYS.codeBlock, NODE_KEYS.link, NODE_KEYS.mention]);

function restoreInLeaf(leaf: TText, pool: Map<string, TElement[]>): Descendant[] {
  if (leaf['code'] === true) return [leaf];
  const pieces: Descendant[] = [];
  let rest = leaf.text;
  for (;;) {
    let best: { readonly at: number; readonly ref: string; readonly mention: TElement; readonly nodes: TElement[] } | null = null;
    for (const [ref, nodes] of pool) {
      const [mention] = nodes;
      if (mention === undefined) continue;
      const at = refIndex(rest, ref);
      if (at !== -1 && (best === null || at < best.at)) best = { at, ref, mention, nodes };
    }
    if (best === null) break;
    best.nodes.shift();
    pieces.push({ ...leaf, text: rest.slice(0, best.at) }, structuredClone(best.mention));
    rest = rest.slice(best.at + best.ref.length);
  }
  if (pieces.length === 0) return [leaf];
  pieces.push({ ...leaf, text: rest });
  return pieces;
}

function restoreInElement(node: TElement, pool: Map<string, TElement[]>): TElement {
  if (NO_MENTION_INSIDE.has(node.type)) return node;
  return { ...node, children: node.children.flatMap((child) => (ElementApi.isElement(child) ? [restoreInElement(child, pool)] : restoreInLeaf(child, pool))) };
}

export function restoreMentions(removed: Value, inserted: Value): Value {
  const pool = mentionsOf(removed);
  if (pool.size === 0) return inserted;
  return inserted.map((block) => restoreInElement(block, pool));
}

export interface ReplaceOptions {
  readonly restoreMentions: boolean;
}

const EDIT: ReplaceOptions = { restoreMentions: true };

function applyHunks(doc: Y.Doc, currentBlocks: Value, nextValue: Value, plan: BlockDiff, options: ReplaceOptions): void {
  if (plan.hunks.length === 0) return;
  const content = doc.get(SHARED_TYPE, Y.XmlText);
  const retainedBlocks = currentBlocks.filter((_block, index) => plan.retainedSet.has(index));
  const takenIds = blockIdsOf(retainedBlocks);
  const delta: Parameters<Y.XmlText['applyDelta']>[0] = [];
  let cursor = 0;
  for (const hunk of plan.hunks) {
    if (hunk.oldStart > cursor) delta.push({ retain: hunk.oldStart - cursor });
    if (hunk.oldCount > 0) delta.push({ delete: hunk.oldCount });
    if (hunk.newCount > 0) {
      const removed = currentBlocks.slice(hunk.oldStart, hunk.oldStart + hunk.oldCount);
      const incoming = nextValue.slice(hunk.newStart, hunk.newStart + hunk.newCount);
      const inserted = withUniqueBlockIds(options.restoreMentions ? restoreMentions(removed, incoming) : incoming, takenIds);
      for (const id of blockIdsOf(inserted)) takenIds.add(id);
      delta.push(...slateNodesToInsertDelta(inserted));
    }
    cursor = hunk.oldStart + hunk.oldCount;
  }
  content.applyDelta(delta);
}

export function replaceValue(doc: Y.Doc, nextValue: Value, options: ReplaceOptions = EDIT): void {
  const currentBlocks = readValue(doc);
  applyHunks(doc, currentBlocks, nextValue, computeBlockDiff(currentBlocks.map(blockFingerprint), nextValue.map(blockFingerprint)), options);
}

export function restoreHunks(doc: Y.Doc, versionValue: Value, hunks: readonly BlockDiffHunk[]): void {
  const currentBlocks = readValue(doc);
  const touched = new Set<number>();
  for (const hunk of hunks) for (let index = hunk.oldStart; index < hunk.oldStart + hunk.oldCount; index += 1) touched.add(index);
  const retainedSet = new Set(currentBlocks.map((_block, index) => index).filter((index) => !touched.has(index)));
  applyHunks(doc, currentBlocks, versionValue, { retainedSet, hunks }, { restoreMentions: false });
}

export function blockDigestOf(blocks: Value): DocBlockDigest[] {
  return blocks.map((block) => {
    const id = block['id'];
    return {
      id: typeof id === 'string' && id !== '' ? id : null,
      fingerprint: shortBlockFingerprint(blockFingerprint(block)),
      markdown: normalizeDocText(valueToMarkdown([block])).replace(/\n+$/, ''),
    };
  });
}

export function liveFingerprints(doc: Y.Doc): string[] {
  return readValue(doc).map((block) => shortBlockFingerprint(blockFingerprint(block)));
}

export function versionContentOf(doc: Y.Doc): CollabVersionContent & { readonly blocks: Value } {
  const blocks = readValue(doc);
  return { projectionMd: valueToMarkdown(blocks), blocks, digest: blockDigestOf(blocks) };
}

export function markdownAfterReplace(doc: Y.Doc, nextValue: Value, options: ReplaceOptions = EDIT): string {
  const copy = new Y.Doc();
  try {
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
    replaceValue(copy, nextValue, options);
    return valueToMarkdown(readValue(copy));
  } finally {
    copy.destroy();
  }
}

export function markdownAfterRestoreHunks(doc: Y.Doc, versionValue: Value, hunks: readonly BlockDiffHunk[]): string {
  const copy = new Y.Doc();
  try {
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
    restoreHunks(copy, versionValue, hunks);
    return valueToMarkdown(readValue(copy));
  } finally {
    copy.destroy();
  }
}

export interface RevertStepValue {
  readonly hunks: readonly BlockDiffHunk[];
  readonly fingerprints: readonly string[];
  readonly value: Value;
}

export function revertSteps(doc: Y.Doc, steps: readonly RevertStepValue[]): boolean {
  for (const step of steps) {
    restoreHunks(doc, step.value, step.hunks);
    if (liveFingerprints(doc).join('\n') !== step.fingerprints.join('\n')) return false;
  }
  return true;
}

export function markdownAfterRevert(doc: Y.Doc, steps: readonly RevertStepValue[]): string | null {
  const copy = new Y.Doc();
  try {
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
    return revertSteps(copy, steps) ? valueToMarkdown(readValue(copy)) : null;
  } finally {
    copy.destroy();
  }
}
