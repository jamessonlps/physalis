import { createHash } from 'node:crypto';
import { ATTACHMENT_MAX_BYTES } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DomainFailure, StorageFailure } from '../../../shared/domain/index.ts';
import {
  attachmentDisposition,
  contentDisposition,
  createBodyGuard,
  detectFileType,
  FILE_PEEK_BYTES,
  isInlineType,
  normalizeAddAttachment,
  normalizeFileId,
  normalizeRemoveAttachment,
  normalizeUpload,
  parseOwnerId,
  storageKeyOf,
  OCTET_STREAM,
  peekBody,
  typeFromFileName,
  uploadDeclaredType,
} from './files.ts';

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
const GIF = Uint8Array.from(Buffer.from('GIF89a......'));
const WEBP = Uint8Array.from(Buffer.from('RIFF\u0001\u0002\u0003\u0004WEBPVP8 '));
const PDF = Uint8Array.from(Buffer.from('%PDF-1.7\n'));
const TEXT = Uint8Array.from(Buffer.from('just text'));

function bytes(size: number, fill = 7): Uint8Array {
  return new Uint8Array(size).fill(fill);
}

function streamOf(chunks: readonly Uint8Array[]): ReadableStream<Uint8Array> {
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[index];
      if (chunk === undefined) controller.close();
      else controller.enqueue(chunk);
      index += 1;
    },
  });
}

async function drain(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  for await (const chunk of stream) parts.push(chunk);
  return Buffer.concat(parts);
}

async function failureOf(work: () => Promise<unknown>): Promise<unknown> {
  try {
    await work();
  } catch (error) {
    return error;
  }
  throw new Error('should fail');
}

describe('[core:upload-declared-type] the type declared for an upload', () => {
  it('[core:upload-declared-type] the file name implies the known types, in any case, and nothing for an unknown or missing extension', () => {
    expect(typeFromFileName('notes.md')).toBe('text/markdown');
    expect(typeFromFileName('GUIDE.MARKDOWN')).toBe('text/markdown');
    expect(typeFromFileName('costs.csv')).toBe('text/csv');
    expect(typeFromFileName('report.final.docx')).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect(typeFromFileName('contract.pdf')).toBe('application/pdf');
    expect(typeFromFileName('photo.JPEG')).toBe('image/jpeg');
    expect(typeFromFileName('script.sh')).toBeNull();
    expect(typeFromFileName('README')).toBeNull();
  });

  it('[core:upload-declared-type] a specific Content-Type wins; a generic or missing one falls back to the declared hint, then to the name', () => {
    expect(uploadDeclaredType('text/csv; charset=utf-8', 'text/plain', 'a.md')).toBe('text/csv; charset=utf-8');
    expect(uploadDeclaredType('application/octet-stream', 'text/markdown', 'a.txt')).toBe('text/markdown');
    expect(uploadDeclaredType('application/x-www-form-urlencoded', null, 'notes.md')).toBe('text/markdown');
    expect(uploadDeclaredType(null, 'Application/Octet-Stream', 'spreadsheet.xlsx')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(uploadDeclaredType('', '  ', 'without-extension')).toBeNull();
    expect(detectFileType(PDF, uploadDeclaredType(null, null, 'not-text.txt'))).toBe('application/pdf');
  });
});

describe('[core:attachment-detected-type] the served type', () => {
  it('[core:attachment-detected-type] the signature of PNG, JPEG, GIF, WebP and PDF beats the declared type', () => {
    expect(detectFileType(PNG, 'text/plain')).toBe('image/png');
    expect(detectFileType(JPEG, 'application/zip')).toBe('image/jpeg');
    expect(detectFileType(GIF, 'text/html')).toBe('image/gif');
    expect(detectFileType(WEBP, 'image/png')).toBe('image/webp');
    expect(detectFileType(PDF, null)).toBe('application/pdf');
    expect(detectFileType(PDF, 'image/svg+xml')).toBe('application/pdf');
  });

  it('[core:attachment-detected-type] a declared type outside the list, text/html and image/png without the signature become application/octet-stream', () => {
    for (const declared of ['text/html', 'image/png', 'image/jpeg', 'application/pdf', 'application/x-sh', 'application/javascript', 'video/mp4', 'garbage', '', null]) {
      expect(detectFileType(TEXT, declared), String(declared)).toBe(OCTET_STREAM);
    }
    expect(detectFileType(new Uint8Array(), 'text/html')).toBe(OCTET_STREAM);
    expect(detectFileType(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]), null)).toBe(OCTET_STREAM);
    expect(detectFileType(Uint8Array.from(Buffer.from('RIFF....WAVE')), null)).toBe(OCTET_STREAM);
  });

  it('[core:attachment-detected-type] SVG stays image/svg+xml, and the closed-list types count, with parameters and case ignored', () => {
    expect(detectFileType(TEXT, 'image/svg+xml')).toBe('image/svg+xml');
    expect(detectFileType(TEXT, 'Text/Plain; charset=utf-8')).toBe('text/plain');
    for (const declared of [
      'text/markdown',
      'text/csv',
      'application/json',
      'application/zip',
      'application/gzip',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    ]) {
      expect(detectFileType(TEXT, declared)).toBe(declared);
    }
  });

  it('[core:attachment-detected-type] the stored type always fits the database regex', () => {
    const regex = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/;
    for (const declared of ['text/plain', 'image/svg+xml', 'TEXT/HTML', 'a/b', '/', 'x'.repeat(300), null]) {
      expect(detectFileType(TEXT, declared)).toMatch(regex);
    }
  });
});

describe('[core:attachment-safe-name] the Content-Disposition', () => {
  it('[core:attachment-safe-name] inline only for raster image and PDF; SVG, HTML and the rest, attachment', () => {
    for (const mime of ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf']) {
      expect(isInlineType(mime)).toBe(true);
      expect(contentDisposition('a.bin', mime)).toMatch(/^inline; /);
    }
    for (const mime of ['image/svg+xml', 'text/html', 'text/plain', 'application/json', OCTET_STREAM]) {
      expect(isInlineType(mime)).toBe(false);
      expect(contentDisposition('a.bin', mime)).toMatch(/^attachment; /);
    }
  });

  it('[core:attachment-safe-name] the plain name goes unchanged in the fallback and in filename*', () => {
    expect(contentDisposition('report-2026.pdf', 'application/pdf')).toBe(
      `inline; filename="report-2026.pdf"; filename*=UTF-8''report-2026.pdf`,
    );
  });

  it('[core:attachment-safe-name] the fallback replaces non-ASCII, quotes, slashes, % and controls with _, and filename* carries the name in UTF-8 with percent-encoding', () => {
    const header = contentDisposition('résumé "final"/v2\\x%.pdf', 'application/pdf');
    expect(header).toBe(
      `inline; filename="r_sum_ _final__v2_x_.pdf"; filename*=UTF-8''r%C3%A9sum%C3%A9%20%22final%22%2Fv2%5Cx%25.pdf`,
    );
    expect(contentDisposition('a\r\nb\tc', OCTET_STREAM)).toBe(`attachment; filename="a__b_c"; filename*=UTF-8''a%0D%0Ab%09c`);
    expect(contentDisposition("it's (1)*.txt", 'text/plain')).toBe(`attachment; filename="it's (1)*.txt"; filename*=UTF-8''it%27s%20%281%29%2A.txt`);
    expect(contentDisposition('日本.txt', 'text/plain')).toBe(`attachment; filename="__.txt"; filename*=UTF-8''%E6%97%A5%E6%9C%AC.txt`);
  });

  it('[core:attachment-safe-name] an empty name falls back to "file", the 255-character one comes out whole and a lone surrogate does not break it', () => {
    expect(contentDisposition('', OCTET_STREAM)).toBe(`attachment; filename="file"; filename*=UTF-8''`);
    expect(contentDisposition('   ', OCTET_STREAM)).toContain('filename="file"');
    const long = 'a'.repeat(255);
    expect(contentDisposition(long, 'text/plain')).toBe(`attachment; filename="${long}"; filename*=UTF-8''${long}`);
    expect(contentDisposition('x\ud800y', 'text/plain')).toBe(`attachment; filename="x_y"; filename*=UTF-8''x%EF%BF%BDy`);
  });

  it('[core:attachment-safe-name] the header never has loose quotes or line breaks', () => {
    const header = contentDisposition('a"b\r\nc;d=e', 'text/plain');
    expect(header).not.toMatch(/[\r\n]/);
    expect(header.match(/"/g)).toHaveLength(2);
  });
});

describe('[core:attachment-disposition] the Content-Disposition of the MCP download', () => {
  it('[core:attachment-disposition] it is always attachment, even for the PDF and the image that the REST download shows inline', () => {
    expect(isInlineType('application/pdf')).toBe(true);
    expect(isInlineType('image/png')).toBe(true);
    expect(attachmentDisposition('statement.pdf')).toBe(`attachment; filename="statement.pdf"; filename*=UTF-8''statement.pdf`);
    expect(attachmentDisposition('photo.png')).toBe(`attachment; filename="photo.png"; filename*=UTF-8''photo.png`);
    expect(contentDisposition('photo.png', 'image/png')).toMatch(/^inline; /);
  });

  it('[core:attachment-disposition] the filename is ASCII without quotes or line breaks and filename* carries the UTF-8 name', () => {
    const header = attachmentDisposition('résumé "final"\r\nv2;x=y.pdf');
    expect(header).not.toMatch(/[\r\n]/);
    expect(header.match(/"/g)).toHaveLength(2);
    expect(header).toBe(`attachment; filename="r_sum_ _final___v2;x=y.pdf"; filename*=UTF-8''r%C3%A9sum%C3%A9%20%22final%22%0D%0Av2%3Bx%3Dy.pdf`);
    expect(attachmentDisposition('日本.txt')).toBe(`attachment; filename="__.txt"; filename*=UTF-8''%E6%97%A5%E6%9C%AC.txt`);
    expect(attachmentDisposition('   ')).toContain('filename="file"');
  });
});

describe('[core:attachment-body-guard] normalizeUpload', () => {
  it('[core:attachment-body-guard] validates name, Content-Length and empty body, collecting the problems', () => {
    expect(normalizeUpload({ name: '  note.txt ', contentLength: 10 })).toEqual({ name: 'note.txt', contentLength: 10 });
    expect(normalizeUpload({ name: 'a', contentLength: ATTACHMENT_MAX_BYTES })).toEqual({ name: 'a', contentLength: ATTACHMENT_MAX_BYTES });
    const issues = (input: Parameters<typeof normalizeUpload>[0]): unknown => {
      try {
        normalizeUpload(input);
      } catch (error) {
        if (error instanceof DomainFailure && error.error.kind === 'validation') return error.error.issues;
      }
      return undefined;
    };
    expect(issues({ name: '', contentLength: 5 })).toEqual([{ path: ['name'], code: 'too_small' }]);
    expect(issues({ name: 'a'.repeat(256), contentLength: 5 })).toEqual([{ path: ['name'], code: 'too_big' }]);
    expect(issues({ name: 'a\u0000', contentLength: 5 })).toEqual([{ path: ['name'], code: 'custom' }]);
    expect(issues({ name: 'a', contentLength: null })).toEqual([{ path: ['header', 'content-length'], code: 'required' }]);
    expect(issues({ name: 'a', contentLength: -1 })).toEqual([{ path: ['header', 'content-length'], code: 'invalid' }]);
    expect(issues({ name: 'a', contentLength: 1.5 })).toEqual([{ path: ['header', 'content-length'], code: 'invalid' }]);
    expect(issues({ name: 'a', contentLength: 0 })).toEqual([{ path: ['body'], code: 'empty' }]);
    expect(issues({ name: '', contentLength: null })).toEqual([
      { path: ['name'], code: 'too_small' },
      { path: ['header', 'content-length'], code: 'required' },
    ]);
  });

  it('[core:attachment-body-guard] above 25 MiB is too_large, and the exact limit passes', () => {
    expect(() => normalizeUpload({ name: 'a', contentLength: ATTACHMENT_MAX_BYTES + 1 })).toThrow(StorageFailure);
    try {
      normalizeUpload({ name: 'a', contentLength: ATTACHMENT_MAX_BYTES + 1 });
    } catch (error) {
      expect(error).toMatchObject({ kind: 'too_large' });
    }
  });
});

describe('[core:attachment-body-guard] the body guard', () => {
  it('[core:attachment-body-guard] counts the size and computes the sha256 without changing the bytes', async () => {
    const chunks = [bytes(10, 1), bytes(5, 2), bytes(1, 3)];
    const guard = createBodyGuard({ declaredBytes: 16 });
    const out = await drain(streamOf(chunks).pipeThrough(guard.stream));
    const whole = Buffer.concat(chunks);
    expect(out.equals(whole)).toBe(true);
    expect(guard.failure()).toBeNull();
    expect(guard.digest()).toEqual({ sizeBytes: 16, sha256: createHash('sha256').update(whole).digest('hex') });
  });

  it('[core:attachment-body-guard] without the end of the body there is no digest', () => {
    const guard = createBodyGuard({ declaredBytes: 4 });
    expect(() => guard.digest()).toThrow(expect.objectContaining({ name: 'StorageFailure', kind: 'length_mismatch' }));
    expect(guard.failure()).toBeNull();
  });

  it('[core:attachment-body-guard] cuts at 25 MiB with too_large and does not deliver what went past the limit', async () => {
    const guard = createBodyGuard({ declaredBytes: ATTACHMENT_MAX_BYTES + 10 });
    const delivered: number[] = [];
    const source = streamOf([bytes(ATTACHMENT_MAX_BYTES - 1), bytes(2), bytes(5)]);
    const error = await failureOf(async () => {
      for await (const chunk of source.pipeThrough(guard.stream)) delivered.push(chunk.byteLength);
    });
    expect(error).toMatchObject({ name: 'StorageFailure', kind: 'too_large' });
    expect(delivered).toEqual([ATTACHMENT_MAX_BYTES - 1]);
    expect(guard.failure()).toBe('too_large');
    expect(() => guard.digest()).toThrow(expect.objectContaining({ kind: 'too_large' }));
  });

  it('[core:attachment-body-guard] cuts above the declared size with too_large', async () => {
    const guard = createBodyGuard({ declaredBytes: 10 });
    const error = await failureOf(() => drain(streamOf([bytes(6), bytes(5)]).pipeThrough(guard.stream)));
    expect(error).toMatchObject({ kind: 'too_large' });
    expect(guard.failure()).toBe('too_large');
  });

  it('[core:attachment-body-guard] a body that ends before the declared size finishes with length_mismatch, the empty one included', async () => {
    const short = createBodyGuard({ declaredBytes: 10 });
    expect(await failureOf(() => drain(streamOf([bytes(9)]).pipeThrough(short.stream)))).toMatchObject({ kind: 'length_mismatch' });
    expect(short.failure()).toBe('length_mismatch');
    expect(() => short.digest()).toThrow(expect.objectContaining({ kind: 'length_mismatch' }));
    const empty = createBodyGuard({ declaredBytes: 3 });
    expect(await failureOf(() => drain(streamOf([]).pipeThrough(empty.stream)))).toMatchObject({ kind: 'length_mismatch' });
  });

  it('[core:attachment-body-guard] a smaller maxBytes applies instead of the default', async () => {
    const guard = createBodyGuard({ declaredBytes: 100, maxBytes: 8 });
    expect(await failureOf(() => drain(streamOf([bytes(9)]).pipeThrough(guard.stream)))).toMatchObject({ kind: 'too_large' });
  });
});

describe('[core:attachment-body-guard] peeking at the first bytes', () => {
  it('[core:attachment-body-guard] the 16-byte peek returns the whole body, losing and repeating nothing, even across several chunks', async () => {
    const whole = Buffer.from(Array.from({ length: 100 }, (_, index) => index));
    const chunks = [whole.subarray(0, 5), whole.subarray(5, 9), whole.subarray(9, 40), whole.subarray(40)];
    const peeked = await peekBody(streamOf(chunks), FILE_PEEK_BYTES);
    expect(Buffer.from(peeked.head).equals(whole.subarray(0, FILE_PEEK_BYTES))).toBe(true);
    expect((await drain(peeked.body)).equals(whole)).toBe(true);
    expect(peeked.sourceFailed()).toBe(false);
  });

  it('[core:attachment-body-guard] with a body under 16 bytes, the peek returns what exists and the whole body; with an empty body, nothing', async () => {
    const small = Buffer.from('brief');
    const peeked = await peekBody(streamOf([small]), FILE_PEEK_BYTES);
    expect(Buffer.from(peeked.head).toString()).toBe('brief');
    expect((await drain(peeked.body)).toString()).toBe('brief');
    const empty = await peekBody(streamOf([]), FILE_PEEK_BYTES);
    expect(empty.head).toHaveLength(0);
    expect(await drain(empty.body)).toHaveLength(0);
  });

  it('[core:attachment-body-guard] a chunk bigger than the peek is not cut in the returned body', async () => {
    const big = Buffer.alloc(1000, 9);
    const peeked = await peekBody(streamOf([big]), FILE_PEEK_BYTES);
    expect(peeked.head).toHaveLength(FILE_PEEK_BYTES);
    expect((await drain(peeked.body)).equals(big)).toBe(true);
  });

  it('[core:attachment-body-guard] the source error after the peek is passed on and marks sourceFailed', async () => {
    let step = 0;
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        step += 1;
        if (step === 1) controller.enqueue(bytes(20));
        else controller.error(new Error('the client gave up'));
      },
    });
    const peeked = await peekBody(source, FILE_PEEK_BYTES);
    expect(peeked.sourceFailed()).toBe(false);
    expect(await failureOf(() => drain(peeked.body))).toMatchObject({ message: 'the client gave up' });
    expect(peeked.sourceFailed()).toBe(true);
  });

  it('[core:attachment-body-guard] cancelling the returned body cancels the source, without marking a failure', async () => {
    let cancelled = false;
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(bytes(20));
      },
      cancel() {
        cancelled = true;
      },
    });
    const peeked = await peekBody(source, FILE_PEEK_BYTES);
    await peeked.body.cancel();
    expect(cancelled).toBe(true);
    expect(peeked.sourceFailed()).toBe(false);
  });

  it('[core:attachment-body-guard] the source error during the peek bubbles up', async () => {
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error('dropped'));
      },
    });
    expect(await failureOf(() => peekBody(source, FILE_PEEK_BYTES))).toMatchObject({ message: 'dropped' });
  });
});

describe('[core:attachment-ids] the ids of the attachment requests', () => {
  const OWNER = '019a0000-0000-7000-8000-000000002001';
  const FILE = '019a0000-0000-7000-8000-000000007001';
  const ATTACHMENT = '019a0000-0000-7000-8000-000000007002';

  function issuesOf(run: () => unknown): unknown {
    try {
      run();
    } catch (error) {
      if (error instanceof DomainFailure && error.error.kind === 'validation') return error.error.issues;
    }
    return undefined;
  }

  it('[core:attachment-ids] the object key is workspace and file', () => {
    expect(storageKeyOf('ws-1', 'file-1')).toBe('ws-1/file-1');
  });

  it('[core:attachment-ids] the owner is only valid as a UUID: the ref and other text are validation on ownerId', () => {
    expect(parseOwnerId(OWNER)).toBe(OWNER);
    expect(issuesOf(() => parseOwnerId('TASK-1'))).toEqual([{ path: ['ownerId'], code: 'invalid_format' }]);
    expect(issuesOf(() => parseOwnerId(42))).toEqual([{ path: ['ownerId'], code: 'invalid_type' }]);
  });

  it('[core:attachment-ids] attaching normalizes the owner and the fileId and refuses what is missing', () => {
    expect(normalizeAddAttachment(OWNER, { fileId: FILE })).toEqual({ ownerId: OWNER, fileId: FILE });
    expect(issuesOf(() => normalizeAddAttachment(OWNER, {}))).toEqual([{ path: ['fileId'], code: 'invalid_type' }]);
    expect(issuesOf(() => normalizeAddAttachment('x', { fileId: FILE }))).toEqual([{ path: ['ownerId'], code: 'invalid_format' }]);
  });

  it('[core:attachment-ids] detaching and discarding validate the ids with the field path', () => {
    expect(normalizeRemoveAttachment(OWNER, ATTACHMENT)).toEqual({ ownerId: OWNER, attachmentId: ATTACHMENT });
    expect(issuesOf(() => normalizeRemoveAttachment(OWNER, 'x'))).toEqual([{ path: ['attachmentId'], code: 'invalid_format' }]);
    expect(normalizeFileId(FILE)).toEqual({ fileId: FILE });
    expect(issuesOf(() => normalizeFileId('x'))).toEqual([{ path: ['fileId'], code: 'invalid_format' }]);
  });
});
