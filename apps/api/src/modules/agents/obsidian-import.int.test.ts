import { ErrorResponse, GetLatestImportOutput, RequestImportRetryResponse } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { grantAgentSession, openTestDb, seedSynthetic, TEST_USER_PASSWORD, type AgentGrant, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractApp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock, ORIGIN } from '../../../test-kit/fake-core.ts';
import { recordingJobQueue } from '../../../test-kit/mcp-kit.ts';

const clock = movableClock(new Date());
const SECRET = 'raw-content-that-never-leaves';

let testDb: TestDb;
let core: ApiCore;
let app: ContractApp;
let api: ContractClient;
let sessionToken: string;
let aurora: SeededWorkspace;
let breeze: SeededWorkspace;
let grant: AgentGrant;
let importId: string;
let failedNote: string;
let importedNote: string;
const queue = recordingJobQueue();

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db, { jobQueue: queue });
  app = createContractApp(core, clock);
  sessionToken = await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD);
  api = createClient(app, sessionToken);
  [aurora, breeze] = (await seedSynthetic(testDb)).workspaces;
  grant = await grantAgentSession(testDb.db, { ctx: { workspaceId: aurora.id, actorId: aurora.userActorId }, agentActorId: aurora.agentActorId });
  const key = () => `route-${randomUUID()}`;
  importId = (await core.beginImport(grant.ctx, { vault: 'Vault', total: 2 }, key())).response.importId;
  const doc = await core.createAgentDoc(grant.ctx, { title: 'Imported', location: { kind: 'space', id: aurora.spaceIds[0] }, source: { system: 'obsidian', account: 'Vault', externalId: 'Imported.md' } }, key());
  importedNote = (await core.recordImportNote(grant.ctx, { importId, path: 'Imported.md', title: 'Imported', kind: 'doc', status: 'imported', ref: doc.response.ref, unresolvedLinks: ['No destination'] }, key())).response.noteId;
  failedNote = (
    await core.recordImportNote(grant.ctx, { importId, path: 'Large.md', title: 'Large', kind: 'doc', status: 'failed', errorCode: 'doc_too_large', rawContent: SECRET, location: { kind: 'space', id: aurora.spaceIds[0] } }, key())
  ).response.noteId;
});

afterAll(async () => {
  await testDb.dispose();
});

const base = (workspaceId: string) => `/workspaces/${workspaceId}`;
const nextKey = () => `try-${randomUUID()}`;

function post(url: string, key: string | undefined, credential: Record<string, string> = { Authorization: `Bearer ${sessionToken}` }): Promise<Response> {
  return Promise.resolve(app.request(url, { method: 'POST', headers: { ...credential, ...(key === undefined ? {} : { 'Idempotency-Key': key }) } }));
}

describe('[api:import-routes-real] the Obsidian import over HTTP with the real core', () => {
  it('[api:import-routes-real] the read returns the latest job with the notes and the links without target, never the raw content, through the person’s cookie and Bearer', async () => {
    const byBearer = await api.get(`${base(aurora.id)}/imports/latest`);
    const byCookie = await app.request(`${base(aurora.id)}/imports/latest`, { headers: { Cookie: `physalis_session=${sessionToken}`, Origin: ORIGIN } });

    expect([byBearer.status, byCookie.status]).toEqual([200, 200]);
    const text = await byBearer.text();
    expect(text).not.toContain(SECRET);
    const { job } = GetLatestImportOutput.parse(JSON.parse(text));
    expect(job).toMatchObject({ id: importId, vault: 'Vault', total: 2, finishedAt: null, agent: { id: aurora.agentActorId } });
    expect(job?.notes.map((note) => [note.id, note.status, note.errorCode, note.attempts])).toEqual([
      [importedNote, 'imported', null, 0],
      [failedNote, 'failed', 'doc_too_large', 0],
    ]);
    expect(job?.notes[0]?.targetRef).toMatch(/^DOC-/);
    expect(job?.notes[0]).toMatchObject({ location: { kind: 'space', id: aurora.spaceIds[0] }, unresolvedLinkCount: 1 });
    expect(job?.unresolvedLinks.map((link) => link.target)).toEqual(['No destination']);
  });

  it('[api:import-routes-real] the read of a workspace without import returns a null job, and Aurora’s job does not appear in Breeze’s', async () => {
    const response = await api.get(`${base(breeze.id)}/imports/latest`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ job: null });
  });

  it('[api:import-routes-real] retry all and one note: 200 with the count, the job in the queue, the repetition with Idempotency-Replayed and the imported note with queued 0', async () => {
    const before = queue.jobs.length;
    const key = nextKey();

    const all = await post(`${base(aurora.id)}/imports/${importId}/retry-failed`, key);
    const replay = await post(`${base(aurora.id)}/imports/${importId}/retry-failed`, key);
    const one = await post(`${base(aurora.id)}/import-notes/${failedNote}/retry`, nextKey());
    const done = await post(`${base(aurora.id)}/import-notes/${importedNote}/retry`, nextKey());

    expect([all.status, replay.status, one.status, done.status]).toEqual([200, 200, 200, 200]);
    expect(all.headers.get('Idempotency-Replayed')).toBeNull();
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(RequestImportRetryResponse.parse(await all.json())).toEqual({ importId, queued: 1 });
    expect(RequestImportRetryResponse.parse(await replay.json())).toEqual({ importId, queued: 1 });
    expect(RequestImportRetryResponse.parse(await one.json())).toEqual({ importId, queued: 1 });
    expect(RequestImportRetryResponse.parse(await done.json())).toEqual({ importId, queued: 0 });
    expect(queue.jobs.slice(before).map((job) => job.queue)).toEqual(['import-retry', 'import-retry']);
    expect(queue.jobs.at(-1)?.payload).toMatchObject({ workspaceId: aurora.id, importId, actorId: aurora.userActorId, noteIds: [failedNote] });
  });

  it('[api:import-routes-real] the same key with another request is 409 idempotency; without key it is 422; without credentials or with a foreign Origin it is 403', async () => {
    const key = nextKey();
    expect((await post(`${base(aurora.id)}/imports/${importId}/retry-failed`, key)).status).toBe(200);

    const reused = await post(`${base(aurora.id)}/import-notes/${failedNote}/retry`, key);
    expect(reused.status).toBe(409);
    expect(ErrorResponse.parse(await reused.json()).error).toMatchObject({ code: 'conflict', details: { reason: 'idempotency' } });
    expect((await post(`${base(aurora.id)}/imports/${importId}/retry-failed`, undefined)).status).toBe(422);
    expect((await post(`${base(aurora.id)}/imports/${importId}/retry-failed`, nextKey(), {})).status).toBe(403);
    expect((await post(`${base(aurora.id)}/imports/${importId}/retry-failed`, nextKey(), { Authorization: `Bearer ${sessionToken}`, Origin: 'http://evil.example' })).status).toBe(403);
    expect((await post(`${base(aurora.id)}/imports/${importId}/retry-failed`, nextKey(), { Cookie: `physalis_session=${sessionToken}` })).status).toBe(403);
  });

  it('[api:import-routes-real] the agent has no route: the MCP token gets 401 on the three; job or note from another workspace or nonexistent is 404 import', async () => {
    const mcp = { Authorization: `Bearer ${grant.token}` };
    expect((await app.request(`${base(aurora.id)}/imports/latest`, { headers: mcp })).status).toBe(401);
    expect((await post(`${base(aurora.id)}/imports/${importId}/retry-failed`, nextKey(), mcp)).status).toBe(401);
    expect((await post(`${base(aurora.id)}/import-notes/${failedNote}/retry`, nextKey(), mcp)).status).toBe(401);

    for (const url of [
      `${base(breeze.id)}/imports/${importId}/retry-failed`,
      `${base(breeze.id)}/import-notes/${failedNote}/retry`,
      `${base(aurora.id)}/imports/${randomUUID()}/retry-failed`,
      `${base(aurora.id)}/import-notes/${randomUUID()}/retry`,
    ]) {
      const response = await post(url, nextKey());
      expect(response.status, url).toBe(404);
      expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ resource: 'import' });
    }
    const missingWorkspace = await post(`${base(randomUUID())}/imports/${importId}/retry-failed`, nextKey());
    expect(ErrorResponse.parse(await missingWorkspace.json()).error.details).toEqual({ resource: 'workspace' });
  });
});
