import { MentionCandidatesOutput } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-12-10T12:00:00.000Z'));

let testDb: TestDb;
let core: ApiCore;
let api: ContractClient;
let aurora: SeededWorkspace;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  const app = createContractApp(core, clock);
  api = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await testDb.dispose();
});

const ctx = () => ({ workspaceId: aurora.id, actorId: aurora.userActorId });
const candidates = async (query: string) => MentionCandidatesOutput.parse(await (await api.get(`/workspaces/${aurora.id}/mention-candidates${query}`)).json()).items;

describe('[api:mention-candidates-http] the candidates of a mention over HTTP', () => {
  it('[api:mention-candidates-http] by title without accent, by the exact ref, only one kind and without q only the newest docs', async () => {
    const [list] = aurora.lists;
    if (list === undefined) throw new Error('seed without a list');
    const word = `Résumé${randomUUID().slice(0, 6)}`;
    const task = (await core.createTask(ctx(), { listId: list.id, title: `Review ${word}` }, randomUUID())).response;
    const doc = (await core.createDoc(ctx(), { title: `Spreadsheet of the ${word}`, location: { kind: 'space', id: aurora.spaceIds[0] } }, randomUUID())).response;

    const plain = word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    expect((await candidates(`?q=${encodeURIComponent(plain)}`)).map((item) => item.id)).toEqual([doc.id, task.id]);
    expect((await candidates(`?q=${encodeURIComponent(word)}&kinds=task`)).map((item) => item.id)).toEqual([task.id]);
    expect((await candidates(`?q=${doc.ref}`)).map((item) => item.id)).toEqual([doc.id]);
    expect((await candidates(`?q=${task.ref.toLowerCase()}&kinds=doc,task`)).map((item) => item.id)).toEqual([task.id]);
    const noTerm = await candidates('?limit=3');
    expect(noTerm.length).toBeGreaterThan(0);
    expect(noTerm.length).toBeLessThanOrEqual(3);
    expect(noTerm.every((item) => item.kind === 'doc')).toBe(true);
    expect(noTerm[0]?.id).toBe(doc.id);
    const tooMany = await api.get(`/workspaces/${aurora.id}/mention-candidates?limit=21`);
    expect(tooMany.status).toBe(422);
  });
});
