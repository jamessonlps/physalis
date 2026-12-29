import { createHash, randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';

import { createListWithTask, listAt, loginApi, numberAt, recordAt, textAt, type ApiReply } from './docs-and-agents-helpers.ts';
import { uniqueName } from './helpers.ts';

const MIB = 1024 * 1024;

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function fakePdf(size: number): Buffer {
  return Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(size - 9)]);
}

test('[e2e:attachment-by-api] uploads, attaches, downloads, detaches and reads the activity through the API: inline only for PDF and image, SVG as attachment, 413 above 25 MB', async ({ request }) => {
  test.setTimeout(120_000);
  const api = await loginApi(request);
  const workspace = await api.workspaceId();
  const first = await createListWithTask(api, 'attachment api');
  const second = await createListWithTask(api, 'attachment api 2');
  const pdf = fakePdf(2 * MIB);
  const pdfSha = sha256(pdf);
  const upload = (name: string, bytes: Buffer, contentType: string): Promise<ApiReply> => api.upload(`/workspaces/${workspace}/files?name=${encodeURIComponent(name)}`, bytes, contentType);

  let uploaded: ApiReply | undefined;
  await expect
    .poll(
      async () => {
        uploaded = await upload('statement.pdf', pdf, 'application/pdf');
        return uploaded.status === 201 ? 201 : `${String(uploaded.status)} ${JSON.stringify(uploaded.body).slice(0, 200)}`;
      },
      { timeout: 30_000, message: 'the PDF upload to return 201' },
    )
    .toBe(201);
  const file = uploaded?.body;
  const fileId = textAt(file, 'id');
  expect(textAt(file, 'ref')).toMatch(/^FILE-\d+$/);
  expect(textAt(file, 'name')).toBe('statement.pdf');
  expect(textAt(file, 'mimeType')).toBe('application/pdf');
  expect(numberAt(file, 'sizeBytes')).toBe(2 * MIB);
  expect(textAt(file, 'sha256')).toBe(pdfSha);

  const attachPath = `/workspaces/${workspace}/items/${first.task.id}/attachments`;
  const key = crypto.randomUUID();
  const attached = await api.post(attachPath, { fileId }, { key });
  expect(attached.status, JSON.stringify(attached.body)).toBe(201);
  const attachmentId = textAt(attached.body, 'id');
  const replay = await api.post(attachPath, { fileId }, { key });
  expect(replay.status).toBe(200);
  expect(replay.headers['idempotency-replayed']).toBe('true');
  expect(textAt(replay.body, 'id')).toBe(attachmentId);

  const listed = await api.get(attachPath);
  expect(listAt(listed.body, 'items')).toHaveLength(1);
  expect(textAt(listed.body, 'items', 0, 'file', 'name')).toBe('statement.pdf');
  expect(textAt(listed.body, 'items', 0, 'author', 'name')).not.toBe('');
  const download = await api.request.get(`/api/workspaces/${workspace}/files/${fileId}/content`);
  expect(download.status()).toBe(200);
  const downloaded = await download.body();
  expect(sha256(downloaded)).toBe(pdfSha);
  const headers = download.headers();
  expect(headers['content-type']).toBe('application/pdf');
  expect(headers['content-length']).toBe(String(2 * MIB));
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['content-disposition']).toMatch(/^inline; filename="statement\.pdf"/);

  const svgBytes = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><title>${uniqueName('drawing')}</title><rect width="10" height="10"/></svg>`);
  const svg = await upload('drawing.svg', svgBytes, 'image/svg+xml');
  expect(svg.status, JSON.stringify(svg.body)).toBe(201);
  const svgId = textAt(svg.body, 'id');
  await api.ok(api.post(`/workspaces/${workspace}/items/${second.task.id}/attachments`, { fileId: svgId }), 'link the SVG');
  const svgDownload = await api.request.get(`/api/workspaces/${workspace}/files/${svgId}/content`);
  expect(svgDownload.status()).toBe(200);
  expect(svgDownload.headers()['content-type']).toBe('image/svg+xml');
  expect(svgDownload.headers()['content-disposition']).toMatch(/^attachment/);
  expect(sha256(await svgDownload.body())).toBe(sha256(svgBytes));

  const big = await upload('huge.pdf', fakePdf(26 * MIB), 'application/pdf');
  expect(big.status).toBe(413);
  expect(recordAt(big.body, 'error')).toMatchObject({ code: 'payload_too_large', message: 'The file is over 25 MB.' });
  expect(JSON.stringify(big.body)).not.toContain('sha256');

  const revisionBefore = numberAt((await api.get(`/workspaces/${workspace}/tasks/${first.task.ref}`)).body, 'revision');
  const removed = await api.delete(`${attachPath}/${attachmentId}`);
  expect(removed.status, JSON.stringify(removed.body)).toBe(200);
  expect(textAt(removed.body, 'id')).toBe(attachmentId);
  expect(listAt((await api.get(attachPath)).body, 'items')).toEqual([]);
  expect((await api.request.get(`/api/workspaces/${workspace}/files/${fileId}/content`)).status()).toBe(404);
  const activity = await api.get(`/workspaces/${workspace}/tasks/${first.task.ref}/activity`);
  const entries = listAt(activity.body, 'items');
  const added = entries.find((entry) => textAt(entry, 'operation') === 'add_attachment');
  const dropped = entries.find((entry) => textAt(entry, 'operation') === 'remove_attachment');
  expect(recordAt(added, 'detail')).toMatchObject({ kind: 'attachment', name: 'statement.pdf' });
  expect(recordAt(dropped, 'detail')).toMatchObject({ kind: 'attachment', name: 'statement.pdf' });
  expect(numberAt((await api.get(`/workspaces/${workspace}/tasks/${first.task.ref}`)).body, 'revision')).toBe(revisionBefore);
  expect(revisionBefore).toBe(first.task.revision);
});
