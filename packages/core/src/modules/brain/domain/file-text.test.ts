import { CHUNK_TEXT_MAX, CHUNKS_PER_ITEM_MAX } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { chunkFile, type FileChunkSource } from './chunking.ts';
import { fileTextFromChunks, type FileTextChunk } from './file-text.ts';
import type { ExtractedSection, ExtractionOutcome } from './extract-types.ts';

const FILE = { ref: 'FILE-7', name: 'report.md' };

function source(sections: readonly ExtractedSection[], overrides: { outcome?: ExtractionOutcome; truncated?: boolean; name?: string } = {}): FileChunkSource {
  return {
    kind: 'file',
    ref: FILE.ref,
    name: overrides.name ?? FILE.name,
    mimeType: 'text/markdown',
    sha256: 'a'.repeat(64),
    result: { outcome: overrides.outcome ?? 'text', sections, truncated: overrides.truncated ?? false, pageCount: null },
  };
}

function stored(input: FileChunkSource): FileTextChunk[] {
  return chunkFile(input).map((chunk) => ({
    ordinal: chunk.ordinal,
    text: chunk.text,
    extraction: typeof chunk.metadata['extraction'] === 'string' ? chunk.metadata['extraction'] : null,
    truncated: chunk.metadata['truncated'] === true,
  }));
}

const section = (body: string, headings: readonly string[] = [], page: number | null = null): ExtractedSection => ({ headings, body, page });

describe('[core:file-text-from-chunks] the text of a file out of the chunks of its published generation', () => {
  it('[core:file-text-from-chunks] the bodies come without the header and joined by a blank line, in the order of ordinal whatever the order they arrive in', () => {
    const first = 'a'.repeat(1500);
    const second = 'b'.repeat(1500);
    const chunks = stored(source([section(first, ['Page 1'], 1), section(second, ['Page 2'], 2)]));
    expect(chunks).toHaveLength(2);
    expect(chunks[0]?.text).toMatch(/^File FILE-7 · report\.md › Page 1\n\n/);
    const expected = { extraction: 'text', truncated: false, text: `${first}\n\n${second}` };
    expect(fileTextFromChunks(FILE, chunks)).toEqual(expected);
    expect(fileTextFromChunks(FILE, [...chunks].reverse())).toEqual(expected);
    expect(fileTextFromChunks(FILE, chunks).text).not.toContain('File FILE-7');
    expect(fileTextFromChunks(FILE, chunks).text).not.toContain('Page');
  });

  it('[core:file-text-from-chunks] no chunk at all is pending, with no text', () => {
    expect(fileTextFromChunks(FILE, [])).toEqual({ extraction: 'pending', truncated: false, text: '' });
  });

  it('[core:file-text-from-chunks] each outcome without text keeps its state and gives an empty text, the header-only chunk never leaking', () => {
    for (const outcome of ['empty', 'unsupported', 'too_large', 'failed'] as const) {
      const chunks = stored(source([], { outcome }));
      expect(chunks).toHaveLength(1);
      expect(chunks[0]?.text).toContain('File FILE-7');
      expect(fileTextFromChunks(FILE, chunks)).toEqual({ extraction: outcome, truncated: false, text: '' });
    }
    const odd: FileTextChunk[] = [{ ordinal: 0, text: 'File FILE-7 · report.md\n\nsomething', extraction: 'unsupported', truncated: false }];
    expect(fileTextFromChunks(FILE, odd).text).toBe('');
    for (const extraction of [null, 'ocr', 'pending']) {
      expect(fileTextFromChunks(FILE, [{ ordinal: 0, text: 'File FILE-7 · report.md', extraction, truncated: false }])).toEqual({ extraction: 'failed', truncated: false, text: '' });
    }
  });

  it('[core:file-text-from-chunks] truncated by the three reasons: the extraction cut the file, the chunk count ceiling and a chunk that reached the size ceiling', () => {
    expect(fileTextFromChunks(FILE, stored(source([section('short text')], { truncated: true })))).toMatchObject({ extraction: 'text', truncated: true, text: 'short text' });
    expect(fileTextFromChunks(FILE, stored(source([section('short text')])))).toMatchObject({ truncated: false });

    const full: FileTextChunk[] = Array.from({ length: CHUNKS_PER_ITEM_MAX }, (_, ordinal) => ({ ordinal, text: `File FILE-7 · report.md\n\npart ${String(ordinal)}`, extraction: 'text', truncated: false }));
    expect(fileTextFromChunks(FILE, full).truncated).toBe(true);
    expect(fileTextFromChunks(FILE, full.slice(1)).truncated).toBe(false);

    const header = 'File FILE-7 · report.md\n\n';
    const huge: FileTextChunk[] = [{ ordinal: 0, text: header + '😀'.repeat(CHUNK_TEXT_MAX - Array.from(header).length), extraction: 'text', truncated: false }];
    expect(Array.from(huge[0]?.text ?? '')).toHaveLength(CHUNK_TEXT_MAX);
    expect(fileTextFromChunks(FILE, huge).truncated).toBe(true);
    const almost: FileTextChunk[] = [{ ordinal: 0, text: header + 'x'.repeat(CHUNK_TEXT_MAX - Array.from(header).length - 1), extraction: 'text', truncated: false }];
    expect(fileTextFromChunks(FILE, almost).truncated).toBe(false);
  });

  it('[core:file-text-from-chunks] a file name with a blank line in it does not leak into the text, with or without headings', () => {
    const name = 'first part\n\nsecond part.md';
    const file = { ref: FILE.ref, name };
    const withHeadings = stored(source([section('the file body', ['Title'])], { name }));
    expect(withHeadings[0]?.text).toContain('second part.md › Title');
    expect(fileTextFromChunks(file, withHeadings).text).toBe('the file body');
    const plain = stored(source([section('the file body')], { name }));
    expect(fileTextFromChunks(file, plain).text).toBe('the file body');
    expect(fileTextFromChunks(file, stored(source([], { outcome: 'empty', name })))).toEqual({ extraction: 'empty', truncated: false, text: '' });
  });

  it('[core:file-text-from-chunks] a chunk of a text file that has only the header (no body) adds nothing: the text is the other chunks', () => {
    const chunks: FileTextChunk[] = [
      { ordinal: 0, text: 'File FILE-7 · report.md', extraction: 'text', truncated: false },
      { ordinal: 1, text: 'File FILE-7 · report.md\n\nbody', extraction: 'text', truncated: false },
    ];
    expect(fileTextFromChunks(FILE, chunks).text).toBe('body');
    expect(fileTextFromChunks(FILE, chunks.slice(0, 1))).toEqual({ extraction: 'text', truncated: false, text: '' });
  });

  it('[core:file-text-from-chunks] a chunk written under another name (the file was renamed after the extraction) has the header cut after the fixed prefix, with headings too', () => {
    const renamed = { ref: FILE.ref, name: 'new name.md' };
    const chunks: FileTextChunk[] = [
      { ordinal: 0, text: 'File FILE-7 · old name.md\n\nbody one', extraction: 'text', truncated: false },
      { ordinal: 1, text: 'File FILE-7 · old name.md › Page 2\n\nbody two', extraction: 'text', truncated: false },
    ];
    expect(fileTextFromChunks(renamed, chunks).text).toBe('body one\n\nbody two');
    expect(fileTextFromChunks(renamed, [{ ordinal: 0, text: 'no prefix\n\nbody', extraction: 'text', truncated: false }]).text).toBe('body');
  });

  it('[core:file-text-from-chunks] a chunk written under another name is cut at its first blank line', () => {
    const chunks: FileTextChunk[] = [{ ordinal: 0, text: 'File FILE-7 · old name.md\n\nbody', extraction: 'text', truncated: false }];
    expect(fileTextFromChunks(FILE, chunks).text).toBe('body');
  });
});
