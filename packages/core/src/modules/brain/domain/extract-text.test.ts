import { zipSync, type Zippable } from 'fflate';
import { describe, expect, it, vi } from 'vitest';
import { StorageFailure } from '../../../shared/domain/index.ts';
import {
  cleanExtractedText,
  DocxReader,
  docxToMarkdown,
  EXTRACT_DOCX_XML_MAX_BYTES,
  EXTRACT_MAX_BYTES,
  EXTRACT_PDF_MAX_PAGES,
  EXTRACT_TEXT_MAX_BYTES,
  EXTRACT_TEXT_MAX_CHARS,
  extractFile,
  extractKindOf,
  pdfPageText,
} from './extract-text.ts';
import type { ExtractionResult } from './extract-types.ts';

type PdfLine = string | { readonly text: string; readonly y: number };
interface PdfPage {
  readonly lines?: readonly PdfLine[];
  readonly image?: boolean;
}

function pdfContent(page: PdfPage): string {
  const commands: string[] = [];
  let nextY = 760;
  for (const line of page.lines ?? []) {
    const text = typeof line === 'string' ? line : line.text;
    const y = typeof line === 'string' ? nextY : line.y;
    commands.push(`BT /F1 12 Tf 1 0 0 1 72 ${String(y)} Tm (${text.replace(/[\\()]/g, (character) => `\\${character}`)}) Tj ET`);
    nextY = y - 16;
  }
  if (page.image === true) commands.push('q 200 0 0 200 72 500 cm BI /W 1 /H 1 /CS /G /BPC 8 ID \u0080 EI Q');
  return commands.join('\n');
}

function buildPdf(pages: readonly PdfPage[], options: { readonly password?: boolean } = {}): Uint8Array {
  const objects: string[] = [];
  const pageIds = pages.map((_page, index) => 5 + index * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${String(id)} 0 R`).join(' ')}] /Count ${String(pages.length)} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[4] = options.password === true ? `<< /Filter /Standard /V 1 /R 2 /P -4 /O <${'ab'.repeat(32)}> /U <${'cd'.repeat(32)}> >>` : '<< /Producer (tests) >>';
  pages.forEach((page, index) => {
    const id = 5 + index * 2;
    const content = pdfContent(page);
    objects[id] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${String(id + 1)} 0 R >>`;
    objects[id + 1] = `<< /Length ${String(Buffer.byteLength(content, 'latin1'))} >>\nstream\n${content}\nendstream`;
  });
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = Buffer.byteLength(body, 'latin1');
    body += `${String(id)} 0 obj\n${objects[id] ?? ''}\nendobj\n`;
  }
  const xref = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${String(objects.length)}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) body += `${String(offsets[id] ?? 0).padStart(10, '0')} 00000 n \n`;
  const encrypt = options.password === true ? '/Encrypt 4 0 R ' : '';
  body += `trailer\n<< /Size ${String(objects.length)} /Root 1 0 R /Info 4 0 R ${encrypt}/ID [<00112233445566778899aabbccddeeff> <00112233445566778899aabbccddeeff>] >>\nstartxref\n${String(xref)}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(body, 'latin1'));
}

interface ZipEntry {
  readonly name: string;
  readonly data: Uint8Array;
  readonly stored?: boolean;
}

function buildZip(entries: readonly ZipEntry[], options: { readonly claimedSize?: number } = {}): Uint8Array {
  const files: Zippable = {};
  for (const entry of entries) files[entry.name] = [entry.data, { level: entry.stored === true ? 0 : 6 }];
  const zipped = zipSync(files);
  if (options.claimedSize === undefined) return zipped;
  const view = new DataView(zipped.buffer, zipped.byteOffset, zipped.byteLength);
  for (let offset = 0; offset + 30 < zipped.length; offset += 1) {
    const signature = view.getUint32(offset, true);
    if (signature === 0x04034b50) view.setUint32(offset + 22, options.claimedSize, true);
    else if (signature === 0x02014b50) view.setUint32(offset + 24, options.claimedSize, true);
  }
  return zipped;
}

const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const docxDocumentXml = (body: string): string => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${WORD_NS}"><w:body>${body}</w:body></w:document>`;

function docxParagraph(text: string, options: { readonly style?: string; readonly list?: boolean } = {}): string {
  const properties = (options.style === undefined ? '' : `<w:pStyle w:val="${options.style}"/>`) + (options.list === true ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' : '');
  return `<w:p>${properties === '' ? '' : `<w:pPr>${properties}</w:pPr>`}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

function buildDocx(body: string): Uint8Array {
  const bytes = (value: string): Uint8Array => new Uint8Array(Buffer.from(value, 'utf8'));
  const part = (name: string, content: string): string => `<?xml version="1.0"?><w:${name} xmlns:w="${WORD_NS}"><w:p><w:r><w:t>${content}</w:t></w:r></w:p></w:${name}>`;
  return buildZip([
    { name: '[Content_Types].xml', data: bytes('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>') },
    { name: 'word/header1.xml', data: bytes(part('hdr', 'TEXT-OF-THE-HEADER')) },
    { name: 'word/document.xml', data: bytes(docxDocumentXml(body)) },
    { name: 'word/footer1.xml', data: bytes(part('ftr', 'TEXT-OF-THE-FOOTER')) },
    { name: 'word/footnotes.xml', data: bytes(part('footnotes', 'TEXT-OF-THE-NOTE')) },
  ]);
}

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MIB = 1024 * 1024;

function streamOf(bytes: Uint8Array, chunkSize = 65536): { readonly stream: ReadableStream<Uint8Array>; readonly state: { pulled: number; cancelled: boolean } } {
  const state = { pulled: 0, cancelled: false };
  let offset = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (offset >= bytes.length) {
          controller.close();
          return;
        }
        const chunk = bytes.subarray(offset, offset + chunkSize);
        offset += chunk.length;
        state.pulled += chunk.length;
        controller.enqueue(chunk);
      },
      cancel() {
        state.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, state };
}

function run(mimeType: string, name: string, bytes: Uint8Array, options: Parameters<typeof extractFile>[1] = {}): Promise<ExtractionResult> {
  return extractFile({ mimeType, name, sizeBytes: bytes.length, open: () => Promise.resolve(streamOf(bytes).stream) }, options);
}

const utf8 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'utf8'));
const bodies = (result: ExtractionResult): string[] => result.sections.map((section) => section.body);

describe('[core:extraction-type-by-file] file type', () => {
  it('[core:extraction-type-by-file] the mime gives PDF, DOCX, text and Markdown; the rest is unsupported', async () => {
    expect(extractKindOf('application/pdf', 'a.bin')).toBe('pdf');
    expect(extractKindOf(DOCX, 'a')).toBe('docx');
    expect(extractKindOf('text/plain', 'a.pdf')).toBe('text');
    expect(extractKindOf('text/csv', 'a')).toBe('text');
    expect(extractKindOf('text/markdown', 'a')).toBe('markdown');
    for (const mime of ['image/png', 'application/json', 'application/zip', 'image/svg+xml', 'text/html', 'application/msword']) {
      expect(extractKindOf(mime, 'statement.pdf')).toBeNull();
      const open = vi.fn();
      expect(await extractFile({ mimeType: mime, name: 'a.docx', sizeBytes: 10, open })).toEqual({ outcome: 'unsupported', sections: [], truncated: false, pageCount: null });
      expect(open).not.toHaveBeenCalled();
    }
  });

  it('[core:extraction-type-by-file] only for application/octet-stream does the extension decide, without distinguishing case', () => {
    expect(extractKindOf('application/octet-stream', 'note.md')).toBe('markdown');
    expect(extractKindOf('application/octet-stream', 'NOTE.Markdown')).toBe('markdown');
    expect(extractKindOf('application/octet-stream', 'log.TXT')).toBe('text');
    expect(extractKindOf('application/octet-stream', 'letter.docx')).toBe('docx');
    expect(extractKindOf('application/octet-stream', 'without-extension')).toBeNull();
    expect(extractKindOf('application/octet-stream', 'photo.png')).toBeNull();
    expect(extractKindOf('application/octet-stream', 'file.pdf')).toBeNull();
    expect(extractKindOf('image/png', 'note.md')).toBeNull();
  });
});

describe('[core:extraction-plain-text] text and Markdown', () => {
  it('[core:extraction-plain-text] UTF-8 with BOM, UTF-16 with BOM and windows-1252', async () => {
    const text = 'Contract not signed\n\n# Clause\n\nDue date: 30 days.';
    const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8(text)]);
    const little = new Uint8Array([0xff, 0xfe, ...Buffer.from(text, 'utf16le')]);
    const big = new Uint8Array([0xfe, 0xff, ...Buffer.from(text, 'utf16le').swap16()]);
    for (const bytes of [utf8(text), withBom, little, big]) {
      const result = await run('text/markdown', 'a.md', bytes);
      expect(result.outcome).toBe('text');
      expect(bodies(result)).toEqual(['Contract not signed', '# Clause\n\nDue date: 30 days.']);
      expect(result.sections.map((section) => section.headings)).toEqual([[], ['Clause']]);
      expect(result.truncated).toBe(false);
    }
    const legacy = new Uint8Array([...utf8('Payment from Jo'), 0xe3, ...utf8('o to Jos'), 0xe9]);
    const result = await run('text/plain', 'old.txt', legacy);
    expect(bodies(result)).toEqual(['Payment from João to José']);
  });

  it('[core:extraction-plain-text] binary with NUL in the first 4 KB is failed; NUL after that only leaves the text', async () => {
    const binary = new Uint8Array([...utf8('MZ binary'), 0, 1, 2, 3]);
    expect(await run('text/plain', 'a.txt', binary)).toEqual({ outcome: 'failed', sections: [], truncated: false, pageCount: null });
    const late = await run('text/plain', 'a.txt', utf8(`${'a'.repeat(5000)}\u0000end`));
    expect(late.outcome).toBe('text');
    expect(bodies(late)).toEqual([`${'a'.repeat(5000)}end`]);
  });

  it('[core:extraction-plain-text] NUL, C0 controls and a lone surrogate are removed; tab and line break stay', async () => {
    expect(cleanExtractedText('a\u0000b\u0001c\u000Bd\u001Fe\tf\r\ng\rh\ni')).toBe('abcde\tf\ng\nh\ni');
    expect(cleanExtractedText('x\ud800y\udc00z')).toBe('x�y�z');
    const result = await run('text/plain', 'a.txt', utf8(`${'a'.repeat(5000)}\u0007\u0000 \u0002ok	end`));
    expect(bodies(result)).toEqual([`${'a'.repeat(5000)} ok	end`]);
    expect((await run('text/plain', 'a.txt', utf8(' \n\u0001\u0002\n \t '))).outcome).toBe('empty');
  });

  it('[core:extraction-plain-text] the stream is read only up to 2 MiB, the body is cancelled and the result is marked truncated', async () => {
    const big = utf8(`${'word '.repeat(1000)}\n`.repeat(900));
    expect(big.length).toBeGreaterThan(3 * MIB);
    const { stream, state } = streamOf(big);
    const result = await extractFile({ mimeType: 'text/plain', name: 'a.txt', sizeBytes: big.length, open: () => Promise.resolve(stream) });
    expect(result.outcome).toBe('text');
    expect(result.truncated).toBe(true);
    expect(state.cancelled).toBe(true);
    expect(state.pulled).toBeLessThanOrEqual(EXTRACT_TEXT_MAX_BYTES + 65536 * 2);
    expect(result.sections.reduce((sum, section) => sum + section.body.length, 0)).toBeLessThanOrEqual(EXTRACT_TEXT_MAX_BYTES);
    const single = streamOf(utf8('a'.repeat(EXTRACT_TEXT_MAX_BYTES + 10)), EXTRACT_TEXT_MAX_BYTES + 10);
    const one = await extractFile({ mimeType: 'text/plain', name: 'a.txt', sizeBytes: 1, open: () => Promise.resolve(single.stream) });
    expect(one.truncated).toBe(true);
    expect(single.state.cancelled).toBe(true);
  });

  it('[core:extraction-plain-text] the 2 MiB cut in the middle of a multi-byte character leaves no garbage; an exact size is not truncated', async () => {
    const wide = utf8('あ'.repeat(Math.ceil(EXTRACT_TEXT_MAX_BYTES / 3) + 100));
    const cut = await run('text/plain', 'a.txt', wide);
    expect(cut.truncated).toBe(true);
    expect(cut.sections.map((section) => section.body).join('')).not.toContain('�');
    const exact = utf8(`a${'\u0001'.repeat(EXTRACT_TEXT_MAX_BYTES - 1)}`);
    const same = streamOf(exact);
    const result = await extractFile({ mimeType: 'text/plain', name: 'a.txt', sizeBytes: exact.length, open: () => Promise.resolve(same.stream) });
    expect(result.truncated).toBe(false);
    expect(same.state.cancelled).toBe(false);
    const next = await run('text/plain', 'a.txt', utf8(`a${'\u0001'.repeat(EXTRACT_TEXT_MAX_BYTES)}`));
    expect(next.truncated).toBe(true);
  });

  it('[core:extraction-plain-text] cuts at 600000 characters and marks truncated', async () => {
    const text = 'abcdefghi '.repeat(70000);
    expect(text.length).toBeGreaterThan(EXTRACT_TEXT_MAX_CHARS);
    const result = await run('text/plain', 'a.txt', utf8(text));
    expect(result.truncated).toBe(true);
    expect(result.sections.reduce((sum, section) => sum + section.body.length, 0)).toBeLessThanOrEqual(EXTRACT_TEXT_MAX_CHARS);
    expect(result.sections.reduce((sum, section) => sum + section.body.length, 0)).toBeGreaterThan(EXTRACT_TEXT_MAX_CHARS - 10);
    const emoji = await run('text/plain', 'a.txt', utf8(`${'a'.repeat(EXTRACT_TEXT_MAX_CHARS - 1)}😀 end`));
    expect(emoji.truncated).toBe(true);
    expect(bodies(emoji)[0]).toBe('a'.repeat(EXTRACT_TEXT_MAX_CHARS - 1));
  });

  it('[core:extraction-plain-text] a read failure and an expired deadline are storage failures, not file failures', async () => {
    const broken = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error('connection dropped with secret data'));
      },
    });
    const failure = await extractFile({ mimeType: 'text/plain', name: 'a.txt', sizeBytes: 5, open: () => Promise.resolve(broken) }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(StorageFailure);
    expect(failure instanceof Error ? failure.message : '').not.toContain('secreto');
    const stalled = new ReadableStream<Uint8Array>({
      pull: () => new Promise<void>(() => undefined),
    });
    const late = await extractFile({ mimeType: 'text/plain', name: 'a.txt', sizeBytes: 5, open: () => Promise.resolve(stalled) }, { readTimeoutMs: 20 }).catch((error: unknown) => error);
    expect(late).toBeInstanceOf(StorageFailure);
    const refused = await extractFile({ mimeType: 'text/plain', name: 'a.txt', sizeBytes: 5, open: () => Promise.reject(new StorageFailure('unavailable')) }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(StorageFailure);
  });
});

describe('[core:extraction-docx] DOCX', () => {
  const heading = (level: string, text: string): string => docxParagraph(text, { style: level });

  it('[core:extraction-docx] paragraphs, headings, lists, table, tab, break and entities become Markdown', () => {
    const body = [
      heading('Title', 'R&#xE9;sum&#xE9;'),
      docxParagraph('Fran&#231;a, Jo&#227;o &amp; context &lt;b&gt; &quot;a&quot; &apos;b&apos; &#128512;'),
      heading('Heading1', 'Scope'),
      docxParagraph('item one', { list: true }),
      docxParagraph('item two', { list: true }),
      '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="0"/></w:numPr></w:pPr><w:r><w:t>no list</w:t></w:r></w:p>',
      heading('Heading 2', 'Detail'),
      heading('Heading3', 'Thin'),
      heading('Heading4', 'Fourth level'),
      '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t>before</w:t><w:tab/><w:t>after</w:t><w:br/><w:t>line 2</w:t><w:cr/><w:t>line 3</w:t></w:r></w:p>',
      '<w:p/>',
      docxParagraph('   '),
      '<w:p><w:r><w:t/></w:r></w:p>',
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Name</w:t></w:r></w:p></w:tc><w:tc>' +
        heading('Heading1', 'Age') +
        '</w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>Ana</w:t></w:r></w:p><w:p><w:r><w:t>Maria</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>30</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
      docxParagraph('after the table'),
      '<w:p><w:r><w:t>out</w:t></w:r><w:r><w:t>&#xD800;&#1114112;&#x41;</w:t></w:r></w:p>',
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>outer</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>i1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>i2</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
        docxParagraph('list in cell', { list: true }) +
        '</w:tc></w:tr></w:tbl>',
      '<w:p><w:r><w:t>inside</w:t></w:r><w:p><w:r><w:t>box</w:t></w:r></w:p><w:r><w:t> from outside</w:t></w:r></w:p>',
      '<w:p><w:pPr><w:pStyle/></w:pPr><w:r><w:t>no style</w:t></w:r></w:p>',
    ].join('');
    expect(docxToMarkdown(docxDocumentXml(body))).toBe(
      [
        '# Résumé',
        'França, João & context <b> "a" \'b\' 😀',
        '# Scope',
        '- item one\n- item two',
        'no list',
        '## Detail',
        '### Thin',
        'Fourth level',
        'before\tafter\nline 2\nline 3',
        'Name\tAge\nAna Maria\t30',
        'after the table',
        'outA',
        'outer i1\ti2 list in cell',
        'box',
        'inside from outside',
        'no style',
      ].join('\n\n'),
    );
  });

  it('[core:extraction-docx] unbalanced XML does not break: stray closing tags, paragraph and table left open', () => {
    expect(docxToMarkdown('</w:p><w:p><w:r><w:t>x</w:t></w:r></w:p>')).toBe('x');
    expect(docxToMarkdown('</w:tc></w:tr><w:tr></w:tc></w:tr><w:p><w:r><w:t>end</w:t></w:r></w:p>')).toBe('end');
    expect(docxToMarkdown('<w:p><w:r><w:t>open')).toBe('open');
    expect(docxToMarkdown('<w:p><w:pStyle w:val="Heading1"/><w:r><w:t>   </w:t></w:r></w:p>')).toBe('');
    expect(docxToMarkdown('<w:pStyle w:val="Title"/><w:numPr/><w:numId w:val="2"/><w:br/><w:tab/><w:t>loose</w:t><w:p><w:r><w:t>ok</w:t></w:r></w:p>loose text')).toBe('ok');
  });

  it('[core:extraction-docx] the chunked reader gives the same text cut at any position, including in the middle of a tag and an entity', () => {
    const xml = docxDocumentXml(
      [
        docxParagraph('Fran&#231;a, Jo&#227;o &amp; context &#x1F600; end', { style: 'Heading1' }),
        '<w:p><w:r><w:t>before</w:t><w:tab/><w:t>after &lt;x&gt;</w:t></w:r></w:p>',
        '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>a</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>b</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
        docxParagraph('item', { list: true }),
      ].join(''),
    );
    const whole = docxToMarkdown(xml);
    expect(whole).toContain('França, João & context 😀 end');
    for (let cut = 0; cut <= xml.length; cut += 1) {
      const reader = new DocxReader();
      reader.write(xml.slice(0, cut));
      reader.write(xml.slice(cut));
      expect(reader.finish(), `cut at ${String(cut)}`).toBe(whole);
    }
    const bytes = new DocxReader();
    for (const character of xml) bytes.write(character);
    expect(bytes.finish()).toBe(whole);
  });

  it('[core:extraction-docx] the reader stops when the text passes the cap and discards the huge open tag', () => {
    const reader = new DocxReader();
    const paragraph = `<w:p><w:r><w:t>${'word '.repeat(1000)}</w:t></w:r></w:p>`;
    let more = true;
    let written = 0;
    while (more) {
      more = reader.write(paragraph.repeat(10));
      written += 10;
    }
    expect(written).toBeLessThan(200);
    expect(reader.stopped).toBe(true);
    expect(reader.finish().length).toBeGreaterThan(EXTRACT_TEXT_MAX_CHARS);
    const garbage = new DocxReader();
    garbage.write(`<w:p><w:r><w:t>before</w:t><w:x ${'y'.repeat(2 * MIB)}`);
    garbage.write(' continues">loose</w:t></w:r></w:p><w:p><w:r><w:t>after</w:t></w:r></w:p>');
    expect(garbage.finish()).toBe('before\n\nafter');
    expect(garbage.stopped).toBe(false);
  });

  it('[core:extraction-docx] the whole file: headings become sections and header, footer and notes are left out', async () => {
    const bytes = buildDocx([docxParagraph('Opening of the contract.'), docxParagraph('Clauses', { style: 'Heading1' }), docxParagraph('First clause.')].join(''));
    const result = await run(DOCX, 'contract.docx', bytes);
    expect(result.outcome).toBe('text');
    expect(result.sections.map((section) => section.headings)).toEqual([[], ['Clauses']]);
    expect(bodies(result)).toEqual(['Opening of the contract.', '# Clauses\n\nFirst clause.']);
    const all = JSON.stringify(result);
    expect(all).not.toContain('HEADER');
    expect(all).not.toContain('FOOTER');
    expect(all).not.toContain('NOTE');
    expect((await run('application/octet-stream', 'contract.docx', bytes)).outcome).toBe('text');
  });

  it('[core:extraction-docx] document.xml stored without compression and a document with no text', async () => {
    const xml = utf8(docxDocumentXml(docxParagraph('Stored without compressing')));
    const stored = buildZip([{ name: 'word/document.xml', data: xml, stored: true }]);
    expect(bodies(await run(DOCX, 'a.docx', stored))).toEqual(['Stored without compressing']);
    const empty = buildZip([{ name: 'word/document.xml', data: utf8(docxDocumentXml('')) }]);
    expect((await run(DOCX, 'a.docx', empty)).outcome).toBe('empty');
  });

  it('[core:extraction-docx] an invalid zip, one without word/document.xml, and a truncated one are failed', async () => {
    const failed = { outcome: 'failed', sections: [], truncated: false, pageCount: null };
    expect(await run(DOCX, 'a.docx', utf8('this is not a zip, it is only plain text'))).toEqual(failed);
    expect(await run(DOCX, 'a.docx', new Uint8Array(0))).toEqual(failed);
    expect(await run(DOCX, 'a.docx', buildZip([{ name: 'word/other.xml', data: utf8('<x/>') }]))).toEqual(failed);
    const whole = buildDocx(docxParagraph('text'));
    expect(await run(DOCX, 'a.docx', whole.subarray(0, 120))).toEqual(failed);
    const corrupt = Uint8Array.from(whole);
    const dataStart = Buffer.from(corrupt).indexOf('word/document.xml') + 'word/document.xml'.length;
    corrupt.fill(0xff, dataStart, dataStart + 8);
    expect(await run(DOCX, 'a.docx', corrupt)).toEqual(failed);
  });

  it('[core:extraction-docx] zip bomb with a header that lies about the size: failed without exhausting memory', async () => {
    const huge = new Uint8Array(EXTRACT_DOCX_XML_MAX_BYTES * 4).fill(97);
    const bomb = buildZip([{ name: 'word/document.xml', data: huge }], { claimedSize: 100 });
    expect(bomb.length).toBeLessThan(200_000);
    const before = process.memoryUsage().rss;
    const started = Date.now();
    expect(await run(DOCX, 'a.docx', bomb)).toEqual({ outcome: 'failed', sections: [], truncated: false, pageCount: null });
    expect(process.memoryUsage().rss - before).toBeLessThan(160 * MIB);
    expect(Date.now() - started).toBeLessThan(20_000);
    const prefix = '<w:p><w:r><w:t>';
    const suffix = '</w:t></w:r></w:p>';
    const filler = new Uint8Array(EXTRACT_DOCX_XML_MAX_BYTES - prefix.length - suffix.length).fill(98);
    const edge = buildZip([{ name: 'word/document.xml', data: new Uint8Array([...utf8(prefix), ...filler, ...utf8(suffix)]) }]);
    const atLimit = await run(DOCX, 'a.docx', edge);
    expect(atLimit.outcome).toBe('text');
    expect(atLimit.truncated).toBe(true);
  }, 60_000);

  it('[core:extraction-docx] linear scan: 5 MB of unclosed w:t and broken tags do not hang', () => {
    const started = Date.now();
    expect(docxToMarkdown(`<w:p>${'<w:t>'.repeat(1_000_000)}`)).toBe('');
    expect(docxToMarkdown(`<w:p><w:t>${'a'.repeat(5_000_000)}`)).toHaveLength(5_000_000);
    expect(docxToMarkdown(`<w:p><w:t>${'&amp;'.repeat(1_000_000)}</w:t></w:p>`)).toHaveLength(1_000_000);
    expect(docxToMarkdown(`<w:p><w:t>text</w:t></w:p><w:t ${'x'.repeat(5_000_000)}`)).toBe('text');
    expect(docxToMarkdown('<w:p><w:pStyle w:val="Heading1</w:p><1>text</w:p>')).toBe('');
    expect(docxToMarkdown('<?xml version="1.0"?><!-- c --><w:p><w:r><w:t>ok</w:t></w:r></w:p>')).toBe('ok');
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('[core:extraction-docx] above 10 MiB by the recorded size the object is not even requested; a recorded size that lies is cut by the counter', async () => {
    const open = vi.fn();
    expect(await extractFile({ mimeType: DOCX, name: 'a.docx', sizeBytes: EXTRACT_MAX_BYTES + 1, open })).toEqual({ outcome: 'too_large', sections: [], truncated: false, pageCount: null });
    expect(open).not.toHaveBeenCalled();
    const { stream, state } = streamOf(new Uint8Array(EXTRACT_MAX_BYTES + 100), 1 * MIB);
    const lying = await extractFile({ mimeType: DOCX, name: 'a.docx', sizeBytes: 1000, open: () => Promise.resolve(stream) });
    expect(lying.outcome).toBe('too_large');
    expect(state.cancelled).toBe(true);
    expect(state.pulled).toBeLessThanOrEqual(EXTRACT_MAX_BYTES + 2 * MIB);
  });
});

describe('[core:extraction-pdf] PDF', () => {
  const pages = (count: number, line: (page: number) => string): PdfPage[] => Array.from({ length: count }, (_, index) => ({ lines: [line(index + 1)] }));

  it('[core:extraction-pdf] text per page, with the page number and the accents', async () => {
    const bytes = buildPdf([
      { lines: ['Contract for the résumé', 'services between the parties.'] },
      { lines: ['Second clause: the café closes in thirty days.'] },
      { lines: ['Venue: São Paulo (SP) \\ end'] },
    ]);
    const result = await run('application/pdf', 'contract.pdf', bytes);
    expect(result.outcome).toBe('text');
    expect(result.pageCount).toBe(3);
    expect(result.truncated).toBe(false);
    expect(result.sections.map((section) => [section.headings, section.page])).toEqual([
      [['Page 1'], 1],
      [['Page 2'], 2],
      [['Page 3'], 3],
    ]);
    expect(bodies(result)).toEqual(['Contract for the résumé services between the parties.', 'Second clause: the café closes in thirty days.', 'Venue: São Paulo (SP) \\ end']);
  });

  it('[core:extraction-pdf] lines joined by a space; a large jump between lines opens a paragraph', async () => {
    const bytes = buildPdf([
      {
        lines: [
          { text: 'First sentence', y: 700 },
          { text: 'continues here.', y: 686 },
          { text: 'Second paragraph.', y: 640 },
          { text: 'Other column.', y: 700 },
        ],
      },
    ]);
    const result = await run('application/pdf', 'a.pdf', bytes);
    expect(bodies(result)).toEqual(['First sentence continues here.\n\nSecond paragraph.\n\nOther column.']);
  });

  it('[core:extraction-pdf] pdfPageText: empty lines vanish, the height comes from the first visible item, and an empty page gives empty text', () => {
    const item = (str: string, y: number, hasEOL: boolean, height = 12) => ({ str, hasEOL, height, transform: [1, 0, 0, 1, 72, y] });
    expect(pdfPageText([])).toBe('');
    expect(pdfPageText([item('', 700, true), item('  ', 690, true)])).toBe('');
    expect(pdfPageText([item('a ', 700, false), item('line', 700, true), item('another', 686, false)])).toBe('a line another');
    expect(pdfPageText([item('a', 700, true, 10), item('b', 600, true, 10)])).toBe('a\n\nb');
    expect(pdfPageText([{ str: 'no transform', hasEOL: true, height: 12, transform: [] }, item('next', 0, true)])).toBe('no transform next');
  });

  it('[core:extraction-pdf] an image-only PDF gives empty; a page with no text in the middle is skipped', async () => {
    const scanned = await run('application/pdf', 'scan.pdf', buildPdf([{ image: true }, { image: true }]));
    expect(scanned).toEqual({ outcome: 'empty', sections: [], truncated: false, pageCount: 2 });
    const mixed = await run('application/pdf', 'mixed.pdf', buildPdf([{ lines: ['First'] }, { image: true }, { lines: ['Third'] }]));
    expect(mixed.sections.map((section) => section.page)).toEqual([1, 3]);
    expect(mixed.pageCount).toBe(3);
  });

  it('[core:extraction-pdf] corrupted, truncated, password-protected and non-PDF files are failed, without a pdfjs message', async () => {
    const failed = { outcome: 'failed', sections: [], truncated: false, pageCount: null };
    const good = buildPdf([{ lines: ['text'] }]);
    expect(await run('application/pdf', 'a.pdf', good.subarray(0, 60))).toEqual(failed);
    expect(await run('application/pdf', 'a.pdf', utf8('%PDF-1.4\ngarbage garbage garbage\n%%EOF'))).toEqual(failed);
    expect(await run('application/pdf', 'a.pdf', utf8('I am not a pdf'))).toEqual(failed);
    const locked = await run('application/pdf', 'a.pdf', buildPdf([{ lines: ['secret'] }], { password: true }));
    expect(locked).toEqual(failed);
    expect(JSON.stringify(locked)).not.toMatch(/password|Password/i);
  });

  it('[core:extraction-pdf] more than 300 pages cuts at 300 and marks truncated', async () => {
    const result = await run('application/pdf', 'long.pdf', buildPdf(pages(EXTRACT_PDF_MAX_PAGES + 1, (page) => `Text of the page ${String(page)}.`)));
    expect(result.outcome).toBe('text');
    expect(result.truncated).toBe(true);
    expect(result.pageCount).toBe(EXTRACT_PDF_MAX_PAGES + 1);
    expect(result.sections).toHaveLength(EXTRACT_PDF_MAX_PAGES);
    expect(bodies(result).at(-1)).toBe('Text of the page 300.');
  }, 60_000);

  it('[core:extraction-pdf] text above 600000 characters cuts in the middle of a page and marks truncated', async () => {
    const line = 'word '.repeat(14).trim();
    const dense = Array.from({ length: 280 }, () => ({ lines: Array.from({ length: 160 }, () => line) }));
    const result = await run('application/pdf', 'dense.pdf', buildPdf(dense));
    expect(result.truncated).toBe(true);
    const chars = result.sections.reduce((sum, section) => sum + section.body.length, 0);
    expect(chars).toBe(EXTRACT_TEXT_MAX_CHARS);
    expect(result.sections.length).toBeLessThan(280);
  }, 120_000);

  it('[core:extraction-pdf] the 600000-character cap that closes exactly on a page does not leave an empty section', async () => {
    const lines = [...Array.from({ length: 29 }, () => 'a'.repeat(79)), 'a'.repeat(80)];
    const full = Array.from({ length: 250 }, () => ({ lines }));
    const result = await run('application/pdf', 'exact.pdf', buildPdf([...full, { lines: ['leftover'] }]));
    expect(result.truncated).toBe(true);
    expect(result.sections).toHaveLength(250);
    expect(result.sections.reduce((sum, section) => sum + section.body.length, 0)).toBe(EXTRACT_TEXT_MAX_CHARS);
  }, 60_000);

  it('[core:extraction-pdf] an expired deadline gives failed', async () => {
    const result = await run('application/pdf', 'a.pdf', buildPdf(pages(EXTRACT_PDF_MAX_PAGES, (page) => `Page ${String(page)}`)), { parseTimeoutMs: 1 });
    expect(result).toEqual({ outcome: 'failed', sections: [], truncated: false, pageCount: null });
  }, 60_000);

  it('[core:extraction-pdf] above 10 MiB by the recorded size the object is not even requested; the counter cuts what lies', async () => {
    const open = vi.fn();
    expect((await extractFile({ mimeType: 'application/pdf', name: 'a.pdf', sizeBytes: EXTRACT_MAX_BYTES + 1, open })).outcome).toBe('too_large');
    expect(open).not.toHaveBeenCalled();
    expect((await run('application/pdf', 'a.pdf', new Uint8Array(EXTRACT_MAX_BYTES + 1))).outcome).toBe('too_large');
    expect((await run('application/pdf', 'a.pdf', buildPdf([{ lines: ['fits'] }]))).outcome).toBe('text');
  });
});
