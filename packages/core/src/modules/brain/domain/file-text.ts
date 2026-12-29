import { CHUNK_TEXT_MAX, CHUNKS_PER_ITEM_MAX, FILE_TEXT_EXTRACTIONS, type FileTextExtraction } from '@physalis/contracts';
import { fileHeader } from './chunking.ts';

export interface FileTextChunk {
  readonly ordinal: number;
  readonly text: string;
  readonly extraction: string | null;
  readonly truncated: boolean;
}

export interface FileText {
  readonly extraction: FileTextExtraction;
  readonly truncated: boolean;
  readonly text: string;
}

const EXTRACTIONS: ReadonlySet<string> = new Set(FILE_TEXT_EXTRACTIONS);

function bodyOf(text: string, header: string, prefix: string): string {
  const start = text.startsWith(header) ? header.length : text.startsWith(prefix) ? prefix.length : 0;
  const gap = text.indexOf('\n\n', start);
  return gap < 0 ? '' : text.slice(gap + 2);
}

export function fileTextFromChunks(file: { readonly ref: string; readonly name: string }, chunks: readonly FileTextChunk[]): FileText {
  if (chunks.length === 0) return { extraction: 'pending', truncated: false, text: '' };
  const ordered = [...chunks].sort((a, b) => a.ordinal - b.ordinal);
  const recorded = ordered.map((chunk) => chunk.extraction).find((value) => value !== null && EXTRACTIONS.has(value));
  const known = FILE_TEXT_EXTRACTIONS.find((value) => value === recorded);
  const extraction = known === undefined || known === 'pending' ? 'failed' : known;
  const truncated =
    ordered.some((chunk) => chunk.truncated) ||
    ordered.length >= CHUNKS_PER_ITEM_MAX ||
    ordered.some((chunk) => Array.from(chunk.text).length >= CHUNK_TEXT_MAX);
  if (extraction !== 'text') return { extraction, truncated, text: '' };
  const header = fileHeader(file, []);
  const prefix = fileHeader({ ref: file.ref, name: '' }, []);
  const bodies = ordered.map((chunk) => bodyOf(chunk.text, header, prefix)).filter((body) => body !== '');
  return { extraction, truncated, text: bodies.join('\n\n') };
}
