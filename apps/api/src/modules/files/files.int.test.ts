import {
  ATTACHMENT_MAX_BYTES,
  ErrorResponse,
  FileResponse,
  ListAttachmentsOutput,
  ListTaskActivityOutput,
  UserId,
  WorkspaceId,
  ActorId,
  Attachment,
  type ExecutionContextInput,
} from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { createLogger } from '@physalis/telemetry';
import { createCoreFixture, openTestDb, seedSynthetic, startTestS3, TEST_USER_PASSWORD, type RunningTestS3, type TestDb } from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app.ts';
import { loginOverHttp } from '../../../test-kit/contract-kit.ts';
import { movableClock, ORIGIN, TEST_AI } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date());
const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
const logLines: string[] = [];
const SECRET_NAME = `confidential-sheet-${randomBytes(6).toString('hex')}.pdf`;

let testDb: TestDb;
let s3: RunningTestS3;
let core: ApiCore;
let app: ReturnType<typeof createApp>;
let token: string;
let aurora: ExecutionContextInput;
let breeze: ExecutionContextInput;
let strangerWorkspaceId: string;

const sink = {
  write(line: string) {
    logLines.push(line);
  },
};

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  [testDb, s3] = await Promise.all([openTestDb({ max: 20 }), startTestS3()]);
  const logger = createLogger({ destination: sink });
  core = createCore(testDb.db, {
    storage: { endpoint: s3.endpoint, bucket: s3.bucket, accessKeyId: s3.app.accessKeyId, secretAccessKey: s3.app.secretAccessKey, region: s3.region, log: logger },
  });
  app = createApp({
    core,
    ai: TEST_AI,
    clock,
    config: { allowedOrigins: [ORIGIN], secureCookies: false, validateResponses: true, mcp: { rateLimitPerMinute: 120, responseTokenLimit: 8000, allowedOrigins: [] }, google: null },
    logger,
  });
  token = await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD);
  const user = await core.authenticate(token, clock.now());
  if (user === null) throw new Error('the login session should open');
  const [auroraSeed, breezeSeed] = (await seedSynthetic(testDb)).workspaces;
  const member = async (workspaceId: string): Promise<ExecutionContextInput> => {
    const actorId = await core.resolveActor(UserId.parse(user.id), WorkspaceId.parse(workspaceId));
    if (actorId === null) throw new Error('the dev user should be a member of the workspace');
    return { workspaceId, actorId: ActorId.parse(actorId) };
  };
  aurora = await member(auroraSeed.id);
  breeze = await member(breezeSeed.id);
  strangerWorkspaceId = (await createCoreFixture(testDb.db, "Someone else's workspace")).workspaceId;
}, 360_000);

afterAll(async () => {
  await testDb.dispose();
  await s3.stop();
  await provider.shutdown();
  trace.disable();
});

const bearer = () => ({ Authorization: `Bearer ${token}` });
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const pdfBytes = (size: number) => Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(size - 9)]);

function upload(workspaceId: string, name: string, bytes: Buffer, headers: Record<string, string> = {}): Promise<Response> {
  return Promise.resolve(
    app.request(`/workspaces/${workspaceId}/files?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { ...bearer(), 'Content-Length': String(bytes.length), ...headers },
      body: bytes,
    }),
  );
}

const jsonKey = (key: string) => ({ ...bearer(), 'Content-Type': 'application/json', 'Idempotency-Key': key });

async function newTask(context: ExecutionContextInput, title: string): Promise<string> {
  const hierarchy = await core.getHierarchy(context);
  const list = hierarchy.spaces.flatMap((space) => space.folders.flatMap((folder) => folder.lists).concat(space.lists)).at(0);
  if (list === undefined) throw new Error('the seed workspace should have a list');
  return (await core.createTask(context, { listId: list.id, title }, randomUUID())).response.id;
}

interface FileRow {
  readonly item_id: string;
  readonly state: string;
  readonly storage_key: string;
  readonly created_at: Date;
}

async function fileRows(workspaceId?: string): Promise<FileRow[]> {
  const result =
    workspaceId === undefined
      ? await testDb.pool.query<FileRow>('SELECT item_id, state, storage_key, created_at FROM files ORDER BY created_at, item_id')
      : await testDb.pool.query<FileRow>('SELECT item_id, state, storage_key, created_at FROM files WHERE workspace_id = $1 ORDER BY created_at, item_id', [workspaceId]);
  return result.rows;
}

describe('[api:attachment-lifecycle] the attachment cycle through the API', () => {
  it('[api:attachment-lifecycle] uploads, attaches, lists, downloads with the headers, sees the activity, detaches and repeats the key; no log line or span carries the file name', async () => {
    const taskId = await newTask(aurora, 'Task for the attachments');
    const bytes = pdfBytes(2 * 1024 * 1024);
    const base = `/workspaces/${aurora.workspaceId}`;

    const uploaded = await upload(aurora.workspaceId, SECRET_NAME, bytes, { 'Content-Type': 'text/plain' });
    expect(uploaded.status).toBe(201);
    const file = FileResponse.parse(await uploaded.json());
    expect(file).toMatchObject({ name: SECRET_NAME, mimeType: 'application/pdf', sizeBytes: bytes.length, sha256: sha(bytes) });

    const attachUrl = `${base}/items/${taskId}/attachments`;
    const attach = () => app.request(attachUrl, { method: 'POST', headers: jsonKey('attachment-cycle'), body: JSON.stringify({ fileId: file.id }) });
    const first = await attach();
    expect(first.status).toBe(201);
    const attachment = Attachment.parse(await first.json());
    const again = await attach();
    expect(again.status).toBe(200);
    expect(again.headers.get('Idempotency-Replayed')).toBe('true');
    expect(Attachment.parse(await again.json())).toEqual(attachment);

    const listed = ListAttachmentsOutput.parse(await (await app.request(attachUrl, { headers: bearer() })).json());
    expect(listed.items.map((item) => item.id)).toEqual([attachment.id]);

    const download = await app.request(`${base}/files/${file.id}/content`, { headers: bearer() });
    expect(download.status).toBe(200);
    expect(download.headers.get('Content-Type')).toBe('application/pdf');
    expect(download.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(download.headers.get('Content-Length')).toBe(String(bytes.length));
    expect(download.headers.get('Content-Disposition')).toMatch(/^inline; filename="confidential-sheet-[0-9a-f]+\.pdf"; filename\*=UTF-8''confidential-sheet-[0-9a-f]+\.pdf$/);
    expect(sha(Buffer.from(await download.arrayBuffer()))).toBe(sha(bytes));

    const activity = async () => ListTaskActivityOutput.parse(await (await app.request(`${base}/tasks/${taskId}/activity`, { headers: bearer() })).json()).items;
    expect((await activity()).filter((entry) => entry.operation.endsWith('_attachment')).map((entry) => [entry.operation, entry.detail])).toEqual([
      ['add_attachment', { kind: 'attachment', attachmentId: attachment.id, name: SECRET_NAME }],
    ]);

    const remove = () => app.request(`${attachUrl}/${attachment.id}`, { method: 'DELETE', headers: { ...bearer(), 'Idempotency-Key': 'detach-cycle' } });
    const removed = await remove();
    expect([removed.status, await removed.json()]).toEqual([200, { id: attachment.id }]);
    const removedAgain = await remove();
    expect([removedAgain.status, removedAgain.headers.get('Idempotency-Replayed')]).toEqual([200, 'true']);
    expect(ListAttachmentsOutput.parse(await (await app.request(attachUrl, { headers: bearer() })).json()).items).toEqual([]);
    expect((await activity()).filter((entry) => entry.operation.endsWith('_attachment')).map((entry) => entry.operation).sort()).toEqual(['add_attachment', 'remove_attachment']);
    expect((await app.request(`${base}/files/${file.id}/content`, { headers: bearer() })).status).toBe(404);

    const [row] = await fileRows(aurora.workspaceId).then((rows) => rows.filter((candidate) => candidate.item_id === file.id));
    expect(row?.state).toBe('deleted');
    const everything = JSON.stringify([logLines, exporter.getFinishedSpans().map((span) => ({ name: span.name, attributes: span.attributes, events: span.events, links: span.links }))]);
    expect(everything).not.toContain(SECRET_NAME);
    expect(everything).not.toContain('confidential-sheet');
    expect(everything).not.toContain(row?.storage_key ?? 'no-key');
  }, 120_000);

  it('[api:attachment-lifecycle] the SVG and the HTML upload and come back as attachment with the stored type; discarding the loose file removes the file', async () => {
    const svg = await upload(aurora.workspaceId, 'drawing.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), { 'Content-Type': 'image/svg+xml' });
    const html = await upload(aurora.workspaceId, 'page.html', Buffer.from('<script>alert(1)</script>'), { 'Content-Type': 'text/html' });
    const svgFile = FileResponse.parse(await svg.json());
    const htmlFile = FileResponse.parse(await html.json());

    const svgDownload = await app.request(`/workspaces/${aurora.workspaceId}/files/${svgFile.id}/content`, { headers: bearer() });
    const htmlDownload = await app.request(`/workspaces/${aurora.workspaceId}/files/${htmlFile.id}/content`, { headers: bearer() });

    expect([svgFile.mimeType, htmlFile.mimeType]).toEqual(['image/svg+xml', 'application/octet-stream']);
    expect(svgDownload.headers.get('Content-Disposition')).toMatch(/^attachment; /);
    expect(htmlDownload.headers.get('Content-Disposition')).toMatch(/^attachment; /);
    expect(htmlDownload.headers.get('Content-Type')).toBe('application/octet-stream');
    await svgDownload.arrayBuffer();
    await htmlDownload.arrayBuffer();

    const discarded = await app.request(`/workspaces/${aurora.workspaceId}/files/${svgFile.id}`, { method: 'DELETE', headers: { ...bearer(), 'Idempotency-Key': 'discard-svg' } });
    expect([discarded.status, await discarded.json()]).toEqual([200, { id: svgFile.id }]);
    expect((await app.request(`/workspaces/${aurora.workspaceId}/files/${svgFile.id}/content`, { headers: bearer() })).status).toBe(404);
  });

  it('[api:attachment-limit-25mb] above 25 MiB by the header gives 413 with nothing written; a body bigger than declared is cut with 413, with no object and no ready file', async () => {
    const before = (await fileRows(aurora.workspaceId)).length;

    const declared = await upload(aurora.workspaceId, 'huge.bin', Buffer.from('x'), { 'Content-Length': String(ATTACHMENT_MAX_BYTES + 1) });
    expect(declared.status).toBe(413);
    expect(ErrorResponse.parse(await declared.json()).error).toMatchObject({ code: 'payload_too_large', message: 'The file is over 25 MB.' });
    expect((await fileRows(aurora.workspaceId)).length).toBe(before);

    const cut = await upload(aurora.workspaceId, 'lied.bin', randomBytes(5000), { 'Content-Length': '1000' });
    expect(cut.status).toBe(413);
    const cutRow = (await fileRows(aurora.workspaceId)).at(-1);
    expect(cutRow?.state).toBe('deleted');

    const short = await upload(aurora.workspaceId, 'brief.bin', randomBytes(500), { 'Content-Length': '1000' });
    expect(short.status).toBe(422);
    expect(ErrorResponse.parse(await short.json()).error.details?.issues).toEqual([{ path: ['body'], code: 'length_mismatch' }]);
  });

  it('[api:attachment-limit-25mb] the upload without Content-Length or with an empty body is 422, and the upload route is the only one exempt from the 1 MiB limit', async () => {
    const noLength = await app.request(`/workspaces/${aurora.workspaceId}/files?name=a.bin`, { method: 'POST', headers: bearer(), body: new Blob(['abc']).stream(), duplex: 'half' });
    const empty = await upload(aurora.workspaceId, 'empty.bin', Buffer.alloc(0));
    const big = await upload(aurora.workspaceId, 'two-mib.bin', randomBytes(2 * 1024 * 1024));

    expect(noLength.status).toBe(422);
    expect(ErrorResponse.parse(await empty.json()).error.details?.issues).toEqual([{ path: ['body'], code: 'empty' }]);
    expect(big.status).toBe(201);
    const tooBigJson = await app.request(`/workspaces/${aurora.workspaceId}/tasks`, {
      method: 'POST',
      headers: { ...jsonKey('json-large'), 'Content-Length': String(2 * 1024 * 1024) },
      body: 'x'.repeat(2 * 1024 * 1024),
    });
    expect(tooBigJson.status).toBe(413);
    expect(ErrorResponse.parse(await tooBigJson.json()).error.message).toBe('The request body is over 1 MB.');
  });
});

describe('[api:attachment-isolation] a session does not touch the files of another workspace', () => {
  it('[api:attachment-isolation] workspace B does not upload, list, attach, download or discard anything from A, and a workspace of another person gets 404 on everything', async () => {
    const taskA = await newTask(aurora, 'Task of A');
    const fileA = FileResponse.parse(await (await upload(aurora.workspaceId, 'of-a.pdf', pdfBytes(1024))).json());
    const fileB = FileResponse.parse(await (await upload(breeze.workspaceId, 'of-b.pdf', pdfBytes(1024))).json());
    const rowsBefore = await fileRows();
    const A = `/workspaces/${aurora.workspaceId}`;
    const B = `/workspaces/${breeze.workspaceId}`;
    const notFound = async (response: Response, resource: string) => {
      expect(response.status).toBe(404);
      expect(ErrorResponse.parse(await response.json()).error.details?.resource).toBe(resource);
    };

    await notFound(await app.request(`${A}/files/${fileB.id}/content`, { headers: bearer() }), 'file');
    await notFound(await app.request(`${B}/files/${fileA.id}/content`, { headers: bearer() }), 'file');
    await notFound(await app.request(`${A}/items/${taskA}/attachments`, { method: 'POST', headers: jsonKey('iso-1'), body: JSON.stringify({ fileId: fileB.id }) }), 'file');
    await notFound(await app.request(`${A}/files/${fileB.id}`, { method: 'DELETE', headers: { ...bearer(), 'Idempotency-Key': 'iso-2' } }), 'file');
    await notFound(await app.request(`${B}/items/${taskA}/attachments`, { headers: bearer() }), 'task');
    await notFound(await app.request(`${B}/items/${taskA}/attachments`, { method: 'POST', headers: jsonKey('iso-3'), body: JSON.stringify({ fileId: fileB.id }) }), 'task');

    const S = `/workspaces/${strangerWorkspaceId}`;
    const stranger = await upload(strangerWorkspaceId, 'intruder.pdf', pdfBytes(256));
    await notFound(stranger, 'workspace');
    await notFound(await app.request(`${S}/files/${fileA.id}/content`, { headers: bearer() }), 'workspace');
    await notFound(await app.request(`${S}/items/${taskA}/attachments`, { headers: bearer() }), 'workspace');
    await notFound(await app.request(`${S}/items/${taskA}/attachments`, { method: 'POST', headers: jsonKey('iso-4'), body: JSON.stringify({ fileId: fileA.id }) }), 'workspace');
    await notFound(await app.request(`${S}/files/${fileA.id}`, { method: 'DELETE', headers: { ...bearer(), 'Idempotency-Key': 'iso-5' } }), 'workspace');

    expect(await fileRows()).toEqual(rowsBefore);
    expect(ListAttachmentsOutput.parse(await (await app.request(`${A}/items/${taskA}/attachments`, { headers: bearer() })).json()).items).toEqual([]);
  });

  it('[api:attachment-isolation] without a session, the upload and the download give 401 and the body is neither read nor written', async () => {
    const before = (await fileRows()).length;

    const up = await app.request(`/workspaces/${aurora.workspaceId}/files?name=a`, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Length': '3' }, body: 'abc' });
    const down = await app.request(`/workspaces/${aurora.workspaceId}/files/${randomUUID()}/content`);

    expect([up.status, down.status]).toEqual([401, 401]);
    expect((await fileRows()).length).toBe(before);
  });
});
