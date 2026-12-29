import { AttachmentId, ATTACHMENT_MAX_BYTES, conflict, ErrorResponse, FileId, forbidden, notFound, validation } from '@physalis/contracts';
import { Attachment, FileResponse, ListAttachmentsOutput } from '@physalis/contracts';
import { DomainFailure, StorageFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, createTestApp, ORIGIN, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const FILE_ID = FileId.parse('019a0000-0000-7000-8000-000000007001');
const ATTACHMENT_ID = AttachmentId.parse('019a0000-0000-7000-8000-000000007002');
const OWNER_ID = '019a0000-0000-7000-8000-000000001201';
const MIB = 1024 * 1024;

const FILE = FileResponse.parse({
  id: FILE_ID,
  ref: 'FILE-1',
  name: 'résumé final.pdf',
  mimeType: 'application/pdf',
  sizeBytes: 11,
  sha256: 'a'.repeat(64),
  createdAt: '2026-11-18T12:00:00.000Z',
});

const ATTACHMENT = Attachment.parse({
  id: ATTACHMENT_ID,
  ownerId: OWNER_ID,
  file: { id: FILE_ID, ref: 'FILE-1', name: FILE.name, mimeType: FILE.mimeType, sizeBytes: FILE.sizeBytes },
  author: { id: ACTOR_ID, kind: 'user', name: 'Dev' },
  createdAt: '2026-11-18T12:00:00.000Z',
});

const KEY = { 'Idempotency-Key': 'attachment-1' };

function bodyOf(text: string): ReadableStream<Uint8Array> {
  return new Blob([text]).stream();
}

async function textOf(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(stream).text();
}

function create(overrides: Partial<ApiCore> = {}) {
  const uploadFile = vi.fn<ApiCore['uploadFile']>(() => Promise.resolve(FILE));
  const openFile = vi.fn<ApiCore['openFile']>(() => Promise.resolve({ file: FILE, body: bodyOf('pdf-content') }));
  const listAttachments = vi.fn<ApiCore['listAttachments']>(() => Promise.resolve({ items: [ATTACHMENT] }));
  const addAttachment = vi.fn<ApiCore['addAttachment']>(() => Promise.resolve({ response: ATTACHMENT, replayed: false }));
  const removeAttachment = vi.fn<ApiCore['removeAttachment']>(() => Promise.resolve({ response: { id: ATTACHMENT_ID }, replayed: false }));
  const discardFile = vi.fn<ApiCore['discardFile']>(() => Promise.resolve({ response: { id: FILE_ID }, replayed: false }));
  const core = { uploadFile, openFile, listAttachments, addAttachment, removeAttachment, discardFile, ...overrides };
  return { ...createTestApp({ core }), uploadFile, openFile, listAttachments, addAttachment, removeAttachment, discardFile };
}

function upload(query: string, body: string | ReadableStream<Uint8Array> | null, headers: Record<string, string> = {}): [string, RequestInit] {
  const text = typeof body === 'string' ? body : null;
  return [
    `${BASE}/files${query}`,
    {
      method: 'POST',
      headers: { ...BEARER, ...(text === null ? {} : { 'Content-Length': String(Buffer.byteLength(text)) }), ...headers },
      ...(body === null ? {} : { body, duplex: 'half' }),
    },
  ];
}

async function errorOf(response: Response, status: number) {
  expect(response.status).toBe(status);
  return ErrorResponse.parse(await response.json()).error;
}

describe('[api:attachment-upload] the file upload', () => {
  it('[api:attachment-upload] the body reaches the core as a stream, with the name from the query, the declared type and size, and the response is 201 with the file', async () => {
    const { app, uploadFile } = create();
    let received = '';
    uploadFile.mockImplementation(async (_ctx, input) => {
      received = await textOf(input.body);
      return FILE;
    });

    const response = await app.request(...upload('?name=r%C3%A9sum%C3%A9%20final.pdf', 'pdf-content', { 'Content-Type': 'text/plain' }));

    expect(response.status).toBe(201);
    expect(FileResponse.parse(await response.json())).toEqual(FILE);
    expect(received).toBe('pdf-content');
    const [ctx, input] = uploadFile.mock.calls[0] ?? [];
    expect(ctx).toMatchObject({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID });
    expect(input).toMatchObject({ name: 'résumé final.pdf', contentType: 'text/plain', contentLength: 11 });
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('[api:attachment-upload] accepts any Content-Type (or none) and does not ask for Idempotency-Key', async () => {
    const { app, uploadFile } = create();

    const noType = await app.request(...upload('?name=a.bin', 'x'));
    const json = await app.request(...upload('?name=a.bin', 'x', { 'Content-Type': 'application/json' }));

    expect([noType.status, json.status]).toEqual([201, 201]);
    expect(uploadFile.mock.calls.map((call) => call[1].contentType)).toEqual(['text/plain;charset=UTF-8', 'application/json']);
  });

  it('[api:attachment-upload] no name in the query is 422 on query.name, without calling the core', async () => {
    const { app, uploadFile } = create();

    const error = await errorOf(await app.request(...upload('', 'x')), 422);

    expect(error.details?.issues).toEqual([{ path: ['query', 'name'], code: 'invalid_type' }]);
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it('[api:attachment-upload] without Content-Length or with one that is not a number, the core receives null or NaN and refuses it; the API returns its 422', async () => {
    const refusals = [
      validation([{ path: ['header', 'content-length'], code: 'required' }]),
      validation([{ path: ['header', 'content-length'], code: 'invalid' }]),
    ];
    const { app, uploadFile } = create();
    uploadFile.mockImplementation(() => Promise.reject(new DomainFailure(refusals.shift() ?? forbidden())));

    const missing = await app.request(`${BASE}/files?name=a`, { method: 'POST', headers: BEARER, body: bodyOf('x'), duplex: 'half' });
    const bad = await app.request(...upload('?name=a', 'x', { 'Content-Length': '12abc' }));

    expect((await errorOf(missing, 422)).details?.issues).toEqual([{ path: ['header', 'content-length'], code: 'required' }]);
    expect((await errorOf(bad, 422)).details?.issues).toEqual([{ path: ['header', 'content-length'], code: 'invalid' }]);
    expect(uploadFile.mock.calls[1]?.[1].contentLength).toBeNaN();
  });

  it('[api:attachment-upload] an empty body reaches the core as an empty stream and its 422 empty comes out the same; with no body at all too', async () => {
    const { app, uploadFile } = create();
    uploadFile.mockImplementation(async (_ctx, input) => {
      expect(await textOf(input.body)).toBe('');
      throw new DomainFailure(validation([{ path: ['body'], code: 'empty' }]));
    });

    const empty = await app.request(...upload('?name=a', ''));
    const none = await app.request(...upload('?name=a', null, { 'Content-Length': '0' }));

    expect((await errorOf(empty, 422)).details?.issues).toEqual([{ path: ['body'], code: 'empty' }]);
    expect(none.status).toBe(422);
    expect(uploadFile).toHaveBeenCalledTimes(2);
  });

  it('[api:attachment-upload] the session is checked before the handler reads the body: without a session it is 401 and the stream is not even pulled', async () => {
    const { app, uploadFile } = create();
    const pull = vi.fn();
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pull();
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );

    const response = await app.request(`${BASE}/files?name=a`, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Length': '5' }, body, duplex: 'half' });

    expect(response.status).toBe(401);
    expect(uploadFile).not.toHaveBeenCalled();
    expect(pull).not.toHaveBeenCalled();
  });

  it('[api:attachment-upload] an agent gets the 403 from the core, and a workspace the person is not a member of gets 404', async () => {
    const { app, uploadFile } = create();
    uploadFile.mockRejectedValueOnce(new DomainFailure(forbidden()));

    expect((await app.request(...upload('?name=a', 'x'))).status).toBe(403);
    const other = await app.request(`/workspaces/019a0000-0000-7000-8000-00000000ffff/files?name=a`, { method: 'POST', headers: { ...BEARER, 'Content-Length': '1' }, body: bodyOf('x'), duplex: 'half' });
    expect(other.status).toBe(404);
  });
});

describe('[api:attachment-limit-25mb] the 25 MiB limit only on upload', () => {
  it('[api:attachment-limit-25mb] the upload goes past the 1 MiB body limit: 2 MiB reach the core', async () => {
    const { app, uploadFile } = create();
    const big = 'a'.repeat(2 * MIB);

    const response = await app.request(...upload('?name=a', big));

    expect(response.status).toBe(201);
    expect(uploadFile.mock.calls[0]?.[1].contentLength).toBe(2 * MIB);
  });

  it('[api:attachment-limit-25mb] above 25 MiB by Content-Length gives 413 in the single format, without calling the core, and the exact limit passes', async () => {
    const { app, uploadFile } = create();

    const over = await app.request(...upload('?name=a', bodyOf('x'), { 'Content-Length': String(ATTACHMENT_MAX_BYTES + 1) }));
    const exact = await app.request(...upload('?name=a', bodyOf('x'), { 'Content-Length': String(ATTACHMENT_MAX_BYTES) }));

    expect(await errorOf(over, 413)).toMatchObject({ code: 'payload_too_large', message: 'The file is over 25 MB.' });
    expect(exact.status).toBe(201);
    expect(uploadFile).toHaveBeenCalledTimes(1);
  });

  it('[api:attachment-limit-25mb] a body that the core cuts during the upload (bigger than declared) is 413, and one that ends earlier is 422 length_mismatch', async () => {
    const { app, uploadFile } = create();
    uploadFile.mockRejectedValueOnce(new StorageFailure('too_large')).mockRejectedValueOnce(new StorageFailure('length_mismatch'));

    const cut = await app.request(...upload('?name=a', 'abc', { 'Content-Length': '2' }));
    const short = await app.request(...upload('?name=a', 'abc'));

    expect(await errorOf(cut, 413)).toMatchObject({ code: 'payload_too_large', message: 'The file is over 25 MB.' });
    expect((await errorOf(short, 422)).details?.issues).toEqual([{ path: ['body'], code: 'length_mismatch' }]);
  });

  it('[api:attachment-limit-25mb] the other routes stay at 1 MiB, including the file ones and those that look like the upload', async () => {
    const { app, addAttachment } = create();
    const big = 'x'.repeat(MIB + 1);
    const json = { ...BEARER, ...KEY, 'Content-Type': 'application/json', 'Content-Length': String(big.length) };

    const attach = await app.request(`${BASE}/items/${OWNER_ID}/attachments`, { method: 'POST', headers: json, body: big });
    const content = await app.request(`${BASE}/files/${FILE_ID}/content`, { method: 'POST', headers: { ...BEARER, 'Content-Length': String(big.length) }, body: big });
    const nested = await app.request(`${BASE}/files/extra`, { method: 'POST', headers: { ...BEARER, 'Content-Length': String(big.length) }, body: big });
    const tasks = await app.request(`${BASE}/tasks`, { method: 'POST', headers: json, body: big });

    for (const response of [attach, content, nested, tasks]) expect(await errorOf(response, 413)).toMatchObject({ code: 'payload_too_large', message: 'The request body is over 1 MB.' });
    expect(addAttachment).not.toHaveBeenCalled();
  });
});

describe('[api:attachment-svg-never-inline] the content download', () => {
  it.each([
    ['image/png', 'inline'],
    ['image/jpeg', 'inline'],
    ['image/gif', 'inline'],
    ['image/webp', 'inline'],
    ['application/pdf', 'inline'],
    ['image/svg+xml', 'attachment'],
    ['text/html', 'attachment'],
    ['text/plain', 'attachment'],
    ['application/zip', 'attachment'],
    ['application/octet-stream', 'attachment'],
  ])('[api:attachment-svg-never-inline] %s comes out as %s, with nosniff and the stored type', async (mimeType, disposition) => {
    const { app, openFile } = create();
    openFile.mockResolvedValue({ file: { ...FILE, mimeType }, body: bodyOf('pdf-content') });

    const response = await app.request(`${BASE}/files/${FILE_ID}/content`, { headers: BEARER });

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe(mimeType);
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Content-Length')).toBe(String(FILE.sizeBytes));
    expect(response.headers.get('Content-Disposition')).toBe(`${disposition}; filename="r_sum_ final.pdf"; filename*=UTF-8''r%C3%A9sum%C3%A9%20final.pdf`);
    expect(await response.text()).toBe('pdf-content');
  });

  it('[api:attachment-svg-never-inline] the core receives the file id; a file that is not a UUID is 422 on the path; without a session it is 401', async () => {
    const { app, openFile } = create();

    await app.request(`${BASE}/files/${FILE_ID}/content`, { headers: BEARER });
    const invalid = await errorOf(await app.request(`${BASE}/files/not-a-uuid/content`, { headers: BEARER }), 422);
    const anonymous = await app.request(`${BASE}/files/${FILE_ID}/content`);

    expect(openFile.mock.calls).toHaveLength(1);
    expect(openFile.mock.calls[0]?.[1]).toBe(FILE_ID);
    expect(invalid.details?.issues).toEqual([{ path: ['path', 'fileId'], code: 'invalid_format' }]);
    expect(anonymous.status).toBe(401);
  });

  it('[api:attachment-svg-never-inline] a file that does not exist is 404 and an agent is 403, with no file body', async () => {
    const { app, openFile } = create();
    openFile.mockRejectedValueOnce(new DomainFailure(notFound('file'))).mockRejectedValueOnce(new DomainFailure(forbidden()));

    const missing = await app.request(`${BASE}/files/${FILE_ID}/content`, { headers: BEARER });
    const agent = await app.request(`${BASE}/files/${FILE_ID}/content`, { headers: BEARER });

    expect((await errorOf(missing, 404)).details?.resource).toBe('file');
    expect(agent.status).toBe(403);
  });
});

describe('[api:attachment-routes] attach, list, detach and discard', () => {
  const owner = `${BASE}/items/${OWNER_ID}/attachments`;

  it('[api:attachment-routes] GET lists the attachments of the owner, only with a UUID in the path', async () => {
    const { app, listAttachments } = create();

    const response = await app.request(owner, { headers: BEARER });
    const byRef = await app.request(`${BASE}/items/TASK-1/attachments`, { headers: BEARER });

    expect(ListAttachmentsOutput.parse(await response.json())).toEqual({ items: [ATTACHMENT] });
    expect(listAttachments.mock.calls[0]?.[1]).toBe(OWNER_ID);
    expect((await errorOf(byRef, 422)).details?.issues).toEqual([{ path: ['path', 'ownerId'], code: 'invalid_format' }]);
  });

  it('[api:attachment-routes] POST attaches with the key and responds 201; the repeat gives 200 with Idempotency-Replayed', async () => {
    const { app, addAttachment } = create();
    addAttachment.mockResolvedValueOnce({ response: ATTACHMENT, replayed: false }).mockResolvedValueOnce({ response: ATTACHMENT, replayed: true });
    const init = { method: 'POST', headers: { ...BEARER, ...KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ fileId: FILE_ID }) };

    const first = await app.request(owner, init);
    const again = await app.request(owner, init);

    expect([first.status, again.status]).toEqual([201, 200]);
    expect(Attachment.parse(await first.json())).toEqual(ATTACHMENT);
    expect([first.headers.get('Idempotency-Replayed'), again.headers.get('Idempotency-Replayed')]).toEqual([null, 'true']);
    expect(addAttachment.mock.calls[0]?.slice(1)).toEqual([OWNER_ID, { fileId: FILE_ID }, 'attachment-1']);
  });

  it('[api:attachment-routes] DELETE of an attachment and of a file respond 200 with the id, and on repeat Idempotency-Replayed: true', async () => {
    const { app, removeAttachment, discardFile } = create();
    removeAttachment.mockResolvedValueOnce({ response: { id: ATTACHMENT_ID }, replayed: false }).mockResolvedValueOnce({ response: { id: ATTACHMENT_ID }, replayed: true });
    discardFile.mockResolvedValueOnce({ response: { id: FILE_ID }, replayed: false }).mockResolvedValueOnce({ response: { id: FILE_ID }, replayed: true });
    const init = { method: 'DELETE', headers: { ...BEARER, ...KEY } };

    const removed = await app.request(`${owner}/${ATTACHMENT_ID}`, init);
    const removedAgain = await app.request(`${owner}/${ATTACHMENT_ID}`, init);
    const discarded = await app.request(`${BASE}/files/${FILE_ID}`, init);
    const discardedAgain = await app.request(`${BASE}/files/${FILE_ID}`, init);

    expect(await removed.json()).toEqual({ id: ATTACHMENT_ID });
    expect(await discarded.json()).toEqual({ id: FILE_ID });
    expect([removed, discarded].map((response) => response.headers.get('Idempotency-Replayed'))).toEqual([null, null]);
    expect([removedAgain, discardedAgain].map((response) => response.headers.get('Idempotency-Replayed'))).toEqual(['true', 'true']);
    expect(removeAttachment.mock.calls[0]?.slice(1)).toEqual([OWNER_ID, ATTACHMENT_ID, 'attachment-1']);
    expect(discardFile.mock.calls[0]?.slice(1)).toEqual([FILE_ID, 'attachment-1']);
  });

  it('[api:attachment-routes] without Idempotency-Key the three writes give 422 on the header, and a body without fileId or outside JSON too', async () => {
    const { app, addAttachment, removeAttachment, discardFile } = create();
    const noKey = { ...BEARER, 'Content-Type': 'application/json' };

    const add = await app.request(owner, { method: 'POST', headers: noKey, body: JSON.stringify({ fileId: FILE_ID }) });
    const remove = await app.request(`${owner}/${ATTACHMENT_ID}`, { method: 'DELETE', headers: BEARER });
    const discard = await app.request(`${BASE}/files/${FILE_ID}`, { method: 'DELETE', headers: BEARER });
    const empty = await app.request(owner, { method: 'POST', headers: { ...noKey, ...KEY }, body: JSON.stringify({}) });
    const text = await app.request(owner, { method: 'POST', headers: { ...BEARER, ...KEY, 'Content-Type': 'text/plain' }, body: 'x' });

    for (const response of [add, remove, discard]) expect((await errorOf(response, 422)).details?.issues?.[0]?.path).toEqual(['header', 'idempotency-key']);
    expect((await errorOf(empty, 422)).details?.issues).toEqual([{ path: ['body', 'fileId'], code: 'invalid_type' }]);
    expect(text.status).toBe(415);
    expect([addAttachment, removeAttachment, discardFile].map((fn) => fn.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it('[api:attachment-routes] the errors of the core come out in the single format: 403, 404, 409 and 422', async () => {
    const { app, addAttachment, removeAttachment, discardFile, listAttachments } = create();
    listAttachments.mockRejectedValueOnce(new DomainFailure(forbidden()));
    addAttachment.mockRejectedValueOnce(new DomainFailure(notFound('file'))).mockRejectedValueOnce(new DomainFailure(conflict('idempotency'))).mockRejectedValueOnce(new DomainFailure(validation([{ path: ['fileId'], code: 'file_already_attached' }])));
    removeAttachment.mockRejectedValueOnce(new DomainFailure(notFound('attachment')));
    discardFile.mockRejectedValueOnce(new DomainFailure(validation([{ path: ['fileId'], code: 'file_in_use' }])));
    const add = { method: 'POST', headers: { ...BEARER, ...KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ fileId: FILE_ID }) };

    expect((await app.request(owner, { headers: BEARER })).status).toBe(403);
    expect((await errorOf(await app.request(owner, add), 404)).details?.resource).toBe('file');
    expect((await errorOf(await app.request(owner, add), 409)).details?.reason).toBe('idempotency');
    expect((await errorOf(await app.request(owner, add), 422)).details?.issues).toEqual([{ path: ['fileId'], code: 'file_already_attached' }]);
    expect((await errorOf(await app.request(`${owner}/${ATTACHMENT_ID}`, { method: 'DELETE', headers: { ...BEARER, ...KEY } }), 404)).details?.resource).toBe('attachment');
    expect((await errorOf(await app.request(`${BASE}/files/${FILE_ID}`, { method: 'DELETE', headers: { ...BEARER, ...KEY } }), 422)).details?.issues).toEqual([{ path: ['fileId'], code: 'file_in_use' }]);
  });

  it('[api:attachment-routes] without a session the six file routes give 401', async () => {
    const { app } = create();
    const requests: [string, string][] = [
      ['GET', owner],
      ['POST', owner],
      ['DELETE', `${owner}/${ATTACHMENT_ID}`],
      ['DELETE', `${BASE}/files/${FILE_ID}`],
      ['GET', `${BASE}/files/${FILE_ID}/content`],
      ['POST', `${BASE}/files?name=a`],
    ];

    for (const [method, url] of requests) expect((await app.request(url, { method, headers: { Origin: ORIGIN } })).status, `${method} ${url}`).toBe(401);
  });
});

describe('[api:attachment-storage-down] the storage is down', () => {
  it('[api:attachment-storage-down] StorageFailure becomes 503 storage_unavailable, too_large 413 and length_mismatch 422, with no S3 message or secret', async () => {
    const { app, openFile, uploadFile } = create();
    openFile.mockRejectedValue(new StorageFailure('unavailable'));
    uploadFile
      .mockRejectedValueOnce(new StorageFailure('unavailable'))
      .mockRejectedValueOnce(new StorageFailure('too_large'))
      .mockRejectedValueOnce(new StorageFailure('length_mismatch'));

    const download = await app.request(`${BASE}/files/${FILE_ID}/content`, { headers: BEARER });
    const unavailable = await app.request(...upload('?name=a', 'x'));
    const tooLarge = await app.request(...upload('?name=a', 'x'));
    const mismatch = await app.request(...upload('?name=a', 'x'));

    const bodies = [await errorOf(download, 503), await errorOf(unavailable, 503), await errorOf(tooLarge, 413), await errorOf(mismatch, 422)];
    expect(bodies.map((body) => body.code)).toEqual(['storage_unavailable', 'storage_unavailable', 'payload_too_large', 'validation']);
    expect(bodies[0]?.message).toBe('The file storage did not respond. Try again.');
    expect(bodies[2]?.message).toBe('The file is over 25 MB.');
    for (const body of bodies) {
      expect(body.traceId).toMatch(/^[0-9a-f]{32}$/);
      expect(JSON.stringify(body)).not.toMatch(/s3|bucket|file storage: /i);
    }
  });
});
