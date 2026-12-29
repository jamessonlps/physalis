import { docSections, normalizeChunkText } from './chunking.ts';
import { StorageFailure } from '../../../shared/domain/index.ts';
import type { ExtractedSection, ExtractionOutcome, ExtractionResult } from './extract-types.ts';

export const EXTRACT_MAX_BYTES = 10 * 1024 * 1024;
export const EXTRACT_TEXT_MAX_BYTES = 2 * 1024 * 1024;
export const EXTRACT_TEXT_MAX_CHARS = 600_000;
export const EXTRACT_PDF_MAX_PAGES = 300;
export const EXTRACT_TIMEOUT_MS = 60_000;
export const EXTRACT_DOCX_XML_MAX_BYTES = 16 * 1024 * 1024;

const BINARY_PEEK_BYTES = 4096;
const ZIP_SLICE_BYTES = 8192;
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const OCTET_STREAM = 'application/octet-stream';

export type ExtractKind = 'pdf' | 'docx' | 'text' | 'markdown';

export interface ExtractSource {
  readonly mimeType: string;
  readonly name: string;
  readonly sizeBytes: number;
  readonly open: () => Promise<ReadableStream<Uint8Array>>;
}

export interface ExtractOptions {
  readonly readTimeoutMs?: number;
  readonly parseTimeoutMs?: number;
}

const EXTENSION_KINDS: ReadonlyMap<string, ExtractKind> = new Map([
  ['.md', 'markdown'],
  ['.markdown', 'markdown'],
  ['.txt', 'text'],
  ['.docx', 'docx'],
]);

export function extractKindOf(mimeType: string, name: string): ExtractKind | null {
  if (mimeType === 'application/pdf') return 'pdf';
  if (mimeType === DOCX_MIME) return 'docx';
  if (mimeType === 'text/plain' || mimeType === 'text/csv') return 'text';
  if (mimeType === 'text/markdown') return 'markdown';
  if (mimeType !== OCTET_STREAM) return null;
  const dot = name.lastIndexOf('.');
  return dot === -1 ? null : (EXTENSION_KINDS.get(name.slice(dot).toLowerCase()) ?? null);
}

function nothing(outcome: Exclude<ExtractionOutcome, 'text'>, pageCount: number | null = null): ExtractionResult {
  return { outcome, sections: [], truncated: false, pageCount };
}

export function cleanExtractedText(text: string): string {
  return text
    .toWellFormed()
    .replace(/\r\n?/g, '\n')
    .replace(/[^\t\n\u0020-\uffff]/g, '');
}

function cutChars(text: string, max: number): { readonly text: string; readonly cut: boolean } {
  if (text.length <= max) return { text, cut: false };
  const head = text.slice(0, max);
  const last = head.charCodeAt(head.length - 1);
  return { text: last >= 0xd800 && last <= 0xdbff ? head.slice(0, -1) : head, cut: true };
}

function textResult(raw: string, truncated: boolean): ExtractionResult {
  const { text, cut } = cutChars(cleanExtractedText(raw), EXTRACT_TEXT_MAX_CHARS);
  const sections = docSections(normalizeChunkText(text)).map((section) => ({ headings: section.headings, body: section.body, page: null }));
  if (sections.length === 0) return nothing('empty');
  return { outcome: 'text', sections, truncated: truncated || cut, pageCount: null };
}

async function readUpTo(body: ReadableStream<Uint8Array>, max: number, timeoutMs: number): Promise<{ readonly bytes: Uint8Array; readonly more: boolean }> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let more = false;
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => {
      resolve('timeout');
    }, timeoutMs);
  });
  try {
    for (;;) {
      let step: Awaited<ReturnType<typeof reader.read>> | 'timeout';
      try {
        step = await Promise.race([reader.read(), expired]);
      } catch {
        throw new StorageFailure('unavailable');
      }
      if (step === 'timeout') {
        await reader.cancel();
        throw new StorageFailure('unavailable');
      }
      if (step.done) break;
      const room = max - total;
      if (room <= 0) {
        more = true;
        break;
      }
      const piece = step.value.length > room ? step.value.subarray(0, room) : step.value;
      chunks.push(piece);
      total += piece.length;
      if (piece.length < step.value.length) {
        more = true;
        break;
      }
    }
    if (more) await reader.cancel();
  } finally {
    clearTimeout(timer);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return { bytes, more };
}

function decodeText(bytes: Uint8Array, more: boolean): string | null {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes, { stream: more });
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes, { stream: more });
  if (bytes.subarray(0, BINARY_PEEK_BYTES).includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: more });
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

function extractPlainText(bytes: Uint8Array, more: boolean): ExtractionResult {
  const decoded = decodeText(bytes, more);
  return decoded === null ? nothing('failed') : textResult(decoded, more);
}

const ENTITY = /&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|amp|lt|gt|quot|apos);/g;

function decodeEntities(text: string): string {
  return text.replace(ENTITY, (_match, entity: string) => {
    switch (entity) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default: {
        const code = entity.startsWith('#x') ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
        return code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? '' : String.fromCodePoint(code);
      }
    }
  });
}

interface Paragraph {
  text: string;
  style: string | null;
  numbered: boolean;
}

const HEADING_STYLE = /^heading ?([1-3])$/i;

function headingLevel(style: string | null): number | null {
  if (style === null) return null;
  if (style.toLowerCase() === 'title') return 1;
  const match = HEADING_STYLE.exec(style);
  return match === null ? null : Number(match[1]);
}

function attribute(tag: string, name: string): string | null {
  const start = tag.indexOf(`${name}="`);
  if (start === -1) return null;
  const from = start + name.length + 2;
  const end = tag.indexOf('"', from);
  return end === -1 ? null : decodeEntities(tag.slice(from, end));
}

const DOCX_CARRY_MAX = 1024 * 1024;
const ENTITY_MAX = 12;

export class DocxReader {
  private readonly blocks: string[] = [];
  private lastKind: 'row' | 'list' | null = null;
  private readonly paragraphs: Paragraph[] = [];
  private readonly rows: string[][] = [];
  private readonly cells: string[] = [];
  private inText = false;
  private inTabs = false;
  private carry = '';
  private chars = 0;
  private enough = false;

  get stopped(): boolean {
    return this.enough;
  }

  write(chunk: string): boolean {
    const buffer = this.carry + chunk;
    this.carry = '';
    let position = 0;
    while (position < buffer.length && this.chars <= EXTRACT_TEXT_MAX_CHARS) {
      const open = buffer.indexOf('<', position);
      if (open === -1) {
        this.tail(buffer.slice(position));
        break;
      }
      if (open > position) this.addText(buffer.slice(position, open));
      const close = buffer.indexOf('>', open + 1);
      if (close === -1) {
        this.carry = buffer.length - open > DOCX_CARRY_MAX ? '' : buffer.slice(open);
        break;
      }
      this.tag(buffer.slice(open + 1, close));
      position = close + 1;
    }
    this.enough = this.chars > EXTRACT_TEXT_MAX_CHARS;
    return !this.enough;
  }

  finish(): string {
    while (this.paragraphs.length > 0) this.finishParagraph();
    return this.blocks.join('\n\n');
  }

  private tail(rest: string): void {
    if (!this.inText) return;
    const amp = rest.lastIndexOf('&');
    if (amp !== -1 && rest.length - amp <= ENTITY_MAX && !rest.includes(';', amp)) {
      this.addText(rest.slice(0, amp));
      this.carry = rest.slice(amp);
    } else this.addText(rest);
  }

  private addText(raw: string): void {
    const current = this.paragraphs[this.paragraphs.length - 1];
    if (this.inText && current !== undefined) current.text += decodeEntities(raw);
  }

  private emit(text: string, kind: 'row' | 'list' | null): void {
    if (text.trim() === '') return;
    const cell = this.cells[this.cells.length - 1];
    if (cell !== undefined) {
      this.cells[this.cells.length - 1] = `${cell} ${text}`.trim();
      return;
    }
    const last = this.blocks[this.blocks.length - 1];
    if (kind !== null && kind === this.lastKind && last !== undefined) {
      this.blocks[this.blocks.length - 1] = `${last}\n${text}`;
      this.chars += text.length + 1;
    } else {
      this.blocks.push(text);
      this.chars += text.length + (this.blocks.length > 1 ? 2 : 0);
    }
    this.lastKind = kind;
  }

  private finishParagraph(): void {
    const paragraph = this.paragraphs.pop();
    const raw = paragraph === undefined ? '' : paragraph.text;
    if (paragraph === undefined || raw.trim() === '') return;
    const inCell = this.cells.length > 0;
    const level = inCell ? null : headingLevel(paragraph.style);
    if (level !== null) this.emit(`${'#'.repeat(level)} ${raw.replace(/\s+/g, ' ').trim()}`, null);
    else if (paragraph.numbered && !inCell) this.emit(`- ${raw.trim()}`, 'list');
    else this.emit(inCell ? raw.replace(/\s+/g, ' ').trim() : raw.trim(), null);
  }

  private tag(tag: string): void {
    const closing = tag.startsWith('/');
    const name = tag.replace(/^\/?([A-Za-z0-9:_.-]*).*$/s, '$1');
    const selfClosing = tag.endsWith('/');
    const current = this.paragraphs[this.paragraphs.length - 1];
    switch (name) {
      case 'w:p':
        if (closing) this.finishParagraph();
        else if (!selfClosing) this.paragraphs.push({ text: '', style: null, numbered: false });
        break;
      case 'w:pStyle':
        if (current !== undefined) current.style = attribute(tag, 'w:val');
        break;
      case 'w:numPr':
        if (current !== undefined && !closing) current.numbered = true;
        break;
      case 'w:numId':
        if (current !== undefined) current.numbered = attribute(tag, 'w:val') !== '0';
        break;
      case 'w:t':
        this.inText = !closing && !selfClosing;
        break;
      case 'w:tabs':
        this.inTabs = !closing;
        break;
      case 'w:tab':
        if (current !== undefined && !this.inTabs) current.text += '\t';
        break;
      case 'w:br':
      case 'w:cr':
        if (current !== undefined) current.text += '\n';
        break;
      case 'w:tr':
        if (closing) this.emit((this.rows.pop() ?? []).join('\t'), 'row');
        else this.rows.push([]);
        break;
      case 'w:tc':
        if (closing) this.rows[this.rows.length - 1]?.push(this.cells.pop() ?? '');
        else this.cells.push('');
        break;
      default:
        break;
    }
  }
}

export function docxToMarkdown(xml: string): string {
  const reader = new DocxReader();
  reader.write(xml);
  return reader.finish();
}

class EnoughText extends Error {}

async function extractDocx(bytes: Uint8Array): Promise<ExtractionResult> {
  try {
    const { Unzip, UnzipInflate } = await import('fflate');
    const reader = new DocxReader();
    const decoder = new TextDecoder('utf-8');
    const found = { value: false };
    let total = 0;
    const unzip = new Unzip((file) => {
      if (file.name !== 'word/document.xml') return;
      found.value = true;
      file.ondata = (error, chunk) => {
        if (error !== null) throw error;
        total += chunk.length;
        if (total > EXTRACT_DOCX_XML_MAX_BYTES) throw new RangeError('document.xml above the limit');
        if (!reader.write(decoder.decode(chunk, { stream: true }))) throw new EnoughText();
      };
      file.start();
    });
    unzip.register(UnzipInflate);
    try {
      for (let start = 0; start < bytes.length; start += ZIP_SLICE_BYTES) {
        unzip.push(bytes.subarray(start, start + ZIP_SLICE_BYTES), start + ZIP_SLICE_BYTES >= bytes.length);
      }
    } catch (error) {
      if (!(error instanceof EnoughText)) throw error;
    }
    if (!found.value) return nothing('failed');
    return textResult(reader.finish(), reader.stopped);
  } catch {
    return nothing('failed');
  }
}

type PdfDocument = Awaited<ReturnType<(typeof import('unpdf'))['getDocumentProxy']>>;

interface PdfLine {
  readonly text: string;
  readonly y: number;
  readonly height: number;
}

interface PdfTextItem {
  readonly str: string;
  readonly hasEOL: boolean;
  readonly height: number;
  readonly transform: readonly number[];
}

export function pdfPageText(items: readonly PdfTextItem[]): string {
  const lines: PdfLine[] = [];
  let text = '';
  let y = 0;
  let height = 0;
  const flush = (): void => {
    const line = text.replace(/\s+/g, ' ').trim();
    if (line !== '') lines.push({ text: line, y, height });
    text = '';
  };
  for (const item of items) {
    if (text.trim() === '' && item.str.trim() !== '') {
      y = item.transform[5] ?? 0;
      height = item.height;
    }
    text += item.str;
    if (item.hasEOL) flush();
  }
  flush();
  const paragraphs: string[] = [];
  let current: string[] = [];
  let previous: PdfLine | null = null;
  for (const line of lines) {
    const drop = previous === null ? 0 : previous.y - line.y;
    const reference = Math.max(line.height, previous === null ? 0 : previous.height);
    if (previous !== null && drop <= reference * 1.8 && drop >= -reference * 0.5) current.push(line.text);
    else {
      if (current.length > 0) paragraphs.push(current.join(' '));
      current = [line.text];
    }
    previous = line;
  }
  if (current.length > 0) paragraphs.push(current.join(' '));
  return paragraphs.join('\n\n');
}

async function readPdf(bytes: Uint8Array, timeoutMs: number): Promise<ExtractionResult> {
  const { getDocumentProxy } = await import('unpdf');
  let document: PdfDocument | undefined;
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new RangeError('extraction timed out'));
    }, timeoutMs);
  });
  const work = async (): Promise<ExtractionResult> => {
    document = await getDocumentProxy(bytes, { verbosity: 0 });
    const pageCount = document.numPages;
    const sections: ExtractedSection[] = [];
    let chars = 0;
    let truncated = pageCount > EXTRACT_PDF_MAX_PAGES;
    for (let number = 1; number <= Math.min(pageCount, EXTRACT_PDF_MAX_PAGES); number += 1) {
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
      const page = await document.getPage(number);
      const content = await page.getTextContent();
      page.cleanup();
      const items = content.items.filter((item) => 'str' in item);
      const body = normalizeChunkText(cleanExtractedText(pdfPageText(items)));
      if (body === '') continue;
      const { text, cut } = cutChars(body, EXTRACT_TEXT_MAX_CHARS - chars);
      if (text !== '') sections.push({ headings: [`Page ${String(number)}`], body: text, page: number });
      chars += text.length;
      if (cut) {
        truncated = true;
        break;
      }
    }
    return sections.length === 0 ? nothing('empty', pageCount) : { outcome: 'text', sections, truncated, pageCount };
  };
  try {
    return await Promise.race([work(), expired]);
  } catch {
    return nothing('failed');
  } finally {
    clearTimeout(timer);
    void Promise.allSettled([document?.loadingTask.destroy()]);
  }
}

export async function extractFile(source: ExtractSource, options: ExtractOptions = {}): Promise<ExtractionResult> {
  const kind = extractKindOf(source.mimeType, source.name);
  if (kind === null) return nothing('unsupported');
  const isText = kind === 'text' || kind === 'markdown';
  if (!isText && source.sizeBytes > EXTRACT_MAX_BYTES) return nothing('too_large');
  const body = await source.open();
  const { bytes, more } = await readUpTo(body, isText ? EXTRACT_TEXT_MAX_BYTES : EXTRACT_MAX_BYTES, options.readTimeoutMs ?? EXTRACT_TIMEOUT_MS);
  if (isText) return extractPlainText(bytes, more);
  if (more) return nothing('too_large');
  return kind === 'docx' ? extractDocx(bytes) : readPdf(bytes, options.parseTimeoutMs ?? EXTRACT_TIMEOUT_MS);
}
