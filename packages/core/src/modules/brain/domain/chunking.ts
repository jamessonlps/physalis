import { createHash } from 'node:crypto';
import { CHUNK_TEXT_MAX, CHUNKS_PER_ITEM_MAX, type AiPolicy } from '@physalis/contracts';
import type { ExtractionResult } from './extract-types.ts';
import { canonicalJson, type CanonicalValue } from '../../../shared/domain/index.ts';

export const PREPARATION_VERSION = 2;
export const TASK_DESCRIPTION_MAX = 3000;
export const SHORT_COMMENT_MAX = 600;
export const DOC_SECTION_MIN = 200;
export const DOC_SECTION_MAX = 2400;
const DOT = ' · ';
const ARROW = ' › ';

export const EMBEDDING_METRIC = 'cosine';

export interface ChunkComment {
  readonly id: string;
  readonly bodyMd: string;
  readonly deleted: boolean;
}

export interface TaskChunkMetadata {
  readonly status: string;
  readonly statusGroup: string;
  readonly priority: string | null;
  readonly listId: string;
  readonly spaceId: string;
  readonly dueDate: string | null;
  readonly dueAt: string | null;
  readonly assigneeActorId: string | null;
}

export interface TaskChunkSource {
  readonly kind: 'task';
  readonly ref: string;
  readonly title: string;
  readonly path: readonly string[];
  readonly descriptionMd: string | null;
  readonly comments: readonly ChunkComment[];
  readonly metadata: TaskChunkMetadata;
}

export interface DocChunkSource {
  readonly kind: 'doc';
  readonly ref: string;
  readonly title: string;
  readonly projectionMd: string;
  readonly serializerVersion: number;
  readonly spaceId: string | null;
}

export type ChunkSource = TaskChunkSource | DocChunkSource;

export interface FileChunkSource {
  readonly kind: 'file';
  readonly ref: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sha256: string;
  readonly result: ExtractionResult;
}

export interface PreparedChunk {
  readonly ordinal: number;
  readonly text: string;
  readonly embeddedTextHash: string;
  readonly tokenCount: number;
  readonly metadata: { readonly [key: string]: CanonicalValue };
}

export function normalizeChunkText(text: string): string {
  return text
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/^[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function charLength(text: string): number {
  return Array.from(text).length;
}

function truncate(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : chars.slice(0, max).join('');
}

export function splitByParagraph(text: string, max: number): string[] {
  const pieces: string[] = [];
  let current = '';
  for (const paragraph of text.split('\n\n')) {
    const slices: string[] = [];
    const chars = Array.from(paragraph);
    for (let start = 0; start < chars.length; start += max) slices.push(chars.slice(start, start + max).join(''));
    for (const slice of slices) {
      if (current === '') current = slice;
      else if (charLength(current) + 2 + charLength(slice) <= max) current = `${current}\n\n${slice}`;
      else {
        pieces.push(current);
        current = slice;
      }
    }
  }
  if (current !== '') pieces.push(current);
  return pieces;
}

function chunk(ordinal: number, header: string, body: string, metadata: PreparedChunk['metadata']): PreparedChunk {
  const text = truncate(body === '' ? header : `${header}\n\n${body}`, CHUNK_TEXT_MAX);
  return { ordinal, text, embeddedTextHash: sha256(text), tokenCount: Math.ceil(charLength(text) / 3), metadata };
}

export function taskHeader(source: Pick<TaskChunkSource, 'ref' | 'path' | 'title'>): string {
  const parts = [`Task ${source.ref}`];
  if (source.path.length > 0) parts.push(source.path.map(normalizeChunkText).join(ARROW));
  parts.push(normalizeChunkText(source.title));
  return parts.join(DOT);
}

export function docHeader(source: Pick<DocChunkSource, 'ref' | 'title'>, headings: readonly string[]): string {
  return `Doc ${source.ref}${DOT}${[normalizeChunkText(source.title), ...headings].join(ARROW)}`;
}

function taskMetadata(source: TaskChunkSource): { readonly [key: string]: CanonicalValue } {
  return { kind: 'task', ref: source.ref, ...source.metadata, preparation: PREPARATION_VERSION };
}

interface CommentGroup {
  readonly lead: string;
  readonly comments: string[];
}

function groupBody(group: CommentGroup): string {
  const parts = group.lead === '' ? [] : [group.lead];
  if (group.comments.length > 0) parts.push(['Comments:', ...group.comments].join('\n\n'));
  return parts.join('\n\n');
}

export function chunkTask(source: TaskChunkSource): PreparedChunk[] {
  const header = taskHeader(source);
  const base = taskMetadata(source);
  const title = normalizeChunkText(source.title);
  const description = normalizeChunkText(source.descriptionMd ?? '');
  const pieces = description === '' ? [] : charLength(description) > TASK_DESCRIPTION_MAX ? splitByParagraph(description, TASK_DESCRIPTION_MAX) : [description];
  const visible = source.comments
    .filter((comment) => !comment.deleted)
    .map((comment) => ({ id: comment.id, body: normalizeChunkText(comment.bodyMd) }))
    .filter((comment) => comment.body !== '');
  const short = visible.filter((comment) => charLength(comment.body) <= SHORT_COMMENT_MAX);
  const long = visible.filter((comment) => charLength(comment.body) > SHORT_COMMENT_MAX);

  const lead = pieces[0] === undefined ? title : `${title}\n\n${pieces[0]}`;
  const first: CommentGroup = { lead, comments: [] };
  const overflow: CommentGroup[] = [];
  let current = first;
  for (const comment of short) {
    if (charLength(groupBody({ lead: current.lead, comments: [...current.comments, comment.body] })) <= TASK_DESCRIPTION_MAX) current.comments.push(comment.body);
    else {
      current = { lead: '', comments: [comment.body] };
      overflow.push(current);
    }
  }
  const bodies: { body: string; metadata: PreparedChunk['metadata'] }[] = [{ body: groupBody(first), metadata: base }];
  for (const piece of pieces.slice(1)) bodies.push({ body: piece, metadata: base });
  for (const group of overflow) bodies.push({ body: groupBody(group), metadata: base });
  for (const comment of long) {
    for (const piece of splitByParagraph(comment.body, TASK_DESCRIPTION_MAX)) bodies.push({ body: `Comment:\n\n${piece}`, metadata: { ...base, commentId: comment.id } });
  }
  return bodies.slice(0, CHUNKS_PER_ITEM_MAX).map((entry, ordinal) => chunk(ordinal, header, entry.body, entry.metadata));
}

interface DocSection {
  readonly headings: readonly string[];
  readonly body: string;
}

const HEADING = /^#{1,3}[ \t]+\S/;
const FENCE = /^[ \t]{0,3}(```|~~~)/;

export function docSections(markdown: string): DocSection[] {
  const sections: { headings: readonly string[]; lines: string[] }[] = [];
  const stack: (string | undefined)[] = [];
  let current: { headings: readonly string[]; lines: string[] } = { headings: [], lines: [] };
  let fence: string | null = null;
  for (const line of markdown.split('\n')) {
    if (FENCE.test(line)) {
      const marker = line.trimStart().slice(0, 3);
      if (fence === null) fence = marker;
      else if (fence === marker) fence = null;
    } else if (fence === null && HEADING.test(line)) {
      const level = line.length - line.replace(/^#+/, '').length;
      const text = line.replace(/^#+[ \t]+/, '').replace(/[ \t]+#+[ \t]*$/, '').trim();
      sections.push(current);
      stack.length = level - 1;
      stack[level - 1] = text;
      current = { headings: stack.filter((entry): entry is string => entry !== undefined), lines: [line] };
      continue;
    }
    current.lines.push(line);
  }
  sections.push(current);
  return sections
    .map((section) => ({ headings: section.headings, body: normalizeChunkText(section.lines.join('\n')) }))
    .filter((section) => section.body !== '');
}

interface SourceSection {
  readonly headings: readonly string[];
  readonly body: string;
  readonly page: number | null;
}

interface SectionStart {
  readonly headings: readonly string[];
  readonly page: number | null;
}

interface MergedSection {
  readonly body: string;
  readonly starts: readonly (SectionStart & { readonly offset: number })[];
}

function startAt(group: MergedSection, offset: number): SectionStart {
  let start: SectionStart = { headings: [], page: null };
  for (const candidate of group.starts) if (candidate.offset <= offset) start = candidate;
  return start;
}

function sectionPieces(sections: readonly SourceSection[]): (SectionStart & { readonly body: string })[] {
  const merged: MergedSection[] = [];
  let pending: MergedSection | null = null;
  for (const section of sections) {
    const group: MergedSection =
      pending === null
        ? { body: section.body, starts: [{ offset: 0, headings: section.headings, page: section.page }] }
        : {
            body: `${pending.body}\n\n${section.body}`,
            starts: [...pending.starts, { offset: pending.body.length + 2, headings: section.headings, page: section.page }],
          };
    if (charLength(group.body) < DOC_SECTION_MIN) pending = group;
    else {
      merged.push(group);
      pending = null;
    }
  }
  if (pending !== null) merged.push(pending);
  return merged.flatMap((group) => {
    if (charLength(group.body) <= DOC_SECTION_MAX) return [{ ...startAt(group, 0), body: group.body }];
    let cursor = 0;
    return splitByParagraph(group.body, DOC_SECTION_MAX).map((body) => {
      const offset = group.body.indexOf(body, cursor);
      cursor = offset + body.length;
      return { ...startAt(group, offset), body };
    });
  });
}

export function chunkDoc(source: DocChunkSource): PreparedChunk[] {
  const metadataOf = (headings: readonly string[]): PreparedChunk['metadata'] => ({
    kind: 'doc',
    ref: source.ref,
    headings: [...headings],
    spaceId: source.spaceId,
    preparation: PREPARATION_VERSION,
  });
  const sections = docSections(normalizeChunkText(source.projectionMd));
  if (sections.length === 0) return [chunk(0, docHeader(source, []), normalizeChunkText(source.title), metadataOf([]))];
  return sectionPieces(sections.map((section) => ({ ...section, page: null })))
    .slice(0, CHUNKS_PER_ITEM_MAX)
    .map((entry, ordinal) => chunk(ordinal, docHeader(source, entry.headings), entry.body, metadataOf(entry.headings)));
}

export function fileHeader(source: Pick<FileChunkSource, 'ref' | 'name'>, headings: readonly string[]): string {
  return `File ${source.ref}${DOT}${[normalizeChunkText(source.name), ...headings].join(ARROW)}`;
}

export function chunkFile(source: FileChunkSource): PreparedChunk[] {
  const { result } = source;
  const metadataOf = (page: number | null): PreparedChunk['metadata'] => ({
    kind: 'file',
    ref: source.ref,
    mimeType: source.mimeType,
    extraction: result.outcome,
    preparation: PREPARATION_VERSION,
    ...(result.truncated ? { truncated: true } : {}),
    ...(page === null ? {} : { page }),
  });
  const sections = result.outcome === 'text' ? result.sections.map((section) => ({ headings: section.headings, body: normalizeChunkText(section.body), page: section.page })).filter((section) => section.body !== '') : [];
  if (sections.length === 0) return [chunk(0, fileHeader(source, []), '', metadataOf(null))];
  return sectionPieces(sections)
    .slice(0, CHUNKS_PER_ITEM_MAX)
    .map((entry, ordinal) => chunk(ordinal, fileHeader(source, entry.headings), entry.body, metadataOf(entry.page)));
}

export function chunkItem(source: ChunkSource): PreparedChunk[] {
  return source.kind === 'task' ? chunkTask(source) : chunkDoc(source);
}

export function inputsHash(source: ChunkSource): string {
  const value: CanonicalValue =
    source.kind === 'task'
      ? {
          preparation: PREPARATION_VERSION,
          kind: 'task',
          ref: source.ref,
          title: source.title,
          path: [...source.path],
          body: source.descriptionMd,
          comments: source.comments.filter((comment) => !comment.deleted).map((comment) => ({ id: comment.id, bodyMd: comment.bodyMd })),
          metadata: { ...source.metadata },
        }
      : {
          preparation: PREPARATION_VERSION,
          kind: 'doc',
          ref: source.ref,
          title: source.title,
          path: [],
          body: source.projectionMd,
          serializerVersion: source.serializerVersion,
          metadata: { spaceId: source.spaceId },
        };
  return sha256(canonicalJson(value));
}

export function fileInputsHash(source: Pick<FileChunkSource, 'ref' | 'name' | 'mimeType' | 'sha256'>): string {
  return sha256(
    canonicalJson({ preparation: PREPARATION_VERSION, kind: 'file', ref: source.ref, name: source.name, mimeType: source.mimeType, sha256: source.sha256 }),
  );
}

export interface EmbeddingSpaceIdentity {
  readonly provider: string;
  readonly model: string;
  readonly dimension: number;
  readonly preparationVersion: number;
  readonly metric: typeof EMBEDDING_METRIC;
}

export interface ConfiguredEmbeddingSpaces<S> {
  readonly cloud: S | null;
  readonly local: S | null;
}

export function pickEmbeddingSpace<S>(policy: AiPolicy, spaces: ConfiguredEmbeddingSpaces<S>): S | null {
  if (policy === 'local_only') return spaces.local;
  return spaces.cloud ?? spaces.local;
}

export function embeddingSpaceKey(space: EmbeddingSpaceIdentity): string {
  return canonicalJson({ ...space });
}
