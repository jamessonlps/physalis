import { randomBytes } from 'node:crypto';
import { crc32, deflateRawSync } from 'node:zlib';

export type PdfLine = string | { readonly text: string; readonly y: number };

export interface PdfPage {
  readonly lines?: readonly PdfLine[];
  readonly image?: boolean;
}

export interface PdfOptions {
  readonly password?: boolean;
  readonly paddingBytes?: number;
}

const LATIN1 = 'latin1';

function escapePdf(text: string): string {
  return text.replace(/[\\()]/g, (character) => `\\${character}`);
}

function pageContent(page: PdfPage): string {
  const commands: string[] = [];
  let nextY = 760;
  for (const line of page.lines ?? []) {
    const text = typeof line === 'string' ? line : line.text;
    const y = typeof line === 'string' ? nextY : line.y;
    commands.push(`BT /F1 12 Tf 1 0 0 1 72 ${String(y)} Tm (${escapePdf(text)}) Tj ET`);
    nextY = y - 16;
  }
  if (page.image === true) commands.push('q 200 0 0 200 72 500 cm BI /W 1 /H 1 /CS /G /BPC 8 ID \u0080 EI Q');
  return commands.join('\n');
}

export function buildPdf(pages: readonly PdfPage[], options: PdfOptions = {}): Uint8Array {
  const objects: string[] = [];
  const pageIds = pages.map((_page, index) => 5 + index * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${String(id)} 0 R`).join(' ')}] /Count ${String(pages.length)} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[4] = options.password === true
    ? `<< /Filter /Standard /V 1 /R 2 /P -4 /O <${'ab'.repeat(32)}> /U <${'cd'.repeat(32)}> >>`
    : '<< /Producer (tests) >>';
  pages.forEach((page, index) => {
    const id = 5 + index * 2;
    const content = pageContent(page);
    objects[id] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${String(id + 1)} 0 R >>`;
    objects[id + 1] = `<< /Length ${String(Buffer.byteLength(content, LATIN1))} >>\nstream\n${content}\nendstream`;
  });
  if (options.paddingBytes !== undefined) {
    const id = objects.length;
    objects[id] = `<< /Length ${String(options.paddingBytes)} >>\nstream\n${randomBytes(options.paddingBytes).toString(LATIN1)}\nendstream`;
  }
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = Buffer.byteLength(body, LATIN1);
    body += `${String(id)} 0 obj\n${objects[id] ?? ''}\nendobj\n`;
  }
  const xref = Buffer.byteLength(body, LATIN1);
  body += `xref\n0 ${String(objects.length)}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) body += `${String(offsets[id] ?? 0).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${String(objects.length)} /Root 1 0 R /Info 4 0 R ${options.password === true ? '/Encrypt 4 0 R ' : ''}/ID [<00112233445566778899aabbccddeeff> <00112233445566778899aabbccddeeff>] >>\nstartxref\n${String(xref)}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(body, LATIN1));
}

export interface ZipEntry {
  readonly name: string;
  readonly data: Uint8Array;
  readonly stored?: boolean;
}

export interface ZipOptions {
  readonly claimedSize?: number;
}

export function buildZip(entries: readonly ZipEntry[], options: ZipOptions = {}): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const stored = entry.stored === true;
    const data = stored ? Buffer.from(entry.data) : deflateRawSync(entry.data);
    const size = options.claimedSize ?? entry.data.length;
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(stored ? 0 : 8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, directory, end]));
}

const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

export function docxDocumentXml(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${WORD_NS}"><w:body>${body}</w:body></w:document>`;
}

export function docxParagraph(text: string, options: { readonly style?: string; readonly list?: boolean } = {}): string {
  const properties =
    (options.style === undefined ? '' : `<w:pStyle w:val="${options.style}"/>`) + (options.list === true ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' : '');
  return `<w:p>${properties === '' ? '' : `<w:pPr>${properties}</w:pPr>`}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

export function buildDocx(body: string): Uint8Array {
  const text = (value: string): Uint8Array => new Uint8Array(Buffer.from(value, 'utf8'));
  const part = (name: string, content: string): string => `<?xml version="1.0"?><w:${name} xmlns:w="${WORD_NS}"><w:p><w:r><w:t>${content}</w:t></w:r></w:p></w:${name}>`;
  return buildZip([
    { name: '[Content_Types].xml', data: text('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>') },
    { name: 'word/header1.xml', data: text(part('hdr', 'TEXT-OF-THE-HEADER')) },
    { name: 'word/document.xml', data: text(docxDocumentXml(body)) },
    { name: 'word/footer1.xml', data: text(part('ftr', 'TEXT-OF-THE-FOOTER')) },
    { name: 'word/footnotes.xml', data: text(part('footnotes', 'TEXT-OF-THE-NOTE')) },
  ]);
}
