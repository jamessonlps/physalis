import { DEFAULT_BRAIN_ABILITIES } from '@physalis/contracts';
import { activity, aiCredentials, aiSettings, idempotencyKeys } from '@physalis/db';
import { createCoreFixture, domainErrorOf, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { requestHash } from '../../../shared/domain/index.ts';
import { createSecretsKey, SecretsUnavailableError } from '../../../shared/domain/index.ts';
import { createCore, openCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;
const secretsKeyBytes = randomBytes(32);

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  core = createCore(testDb.db, { secretsKey: createSecretsKey(secretsKeyBytes) });
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'AI settings workspace');
});

const key = () => randomUUID();
const newSecret = () => `key-${randomUUID()}-${randomBytes(8).toString('hex')}`;
const OPERATIONS = ['set_ai_credential', 'remove_ai_credential', 'set_ai_app_models'];

async function settingsActivities(workspaceId = fx.workspaceId) {
  return testDb.db
    .select({ operation: activity.operation, itemId: activity.itemId, actorId: activity.actorId, before: activity.before, after: activity.after, revision: activity.revision, sessionId: activity.sessionId })
    .from(activity)
    .where(and(eq(activity.workspaceId, workspaceId), inArray(activity.operation, OPERATIONS)))
    .orderBy(asc(activity.id));
}

async function revisionOf(workspaceId = fx.workspaceId): Promise<number | undefined> {
  const [row] = await testDb.db.select({ revision: aiSettings.revision }).from(aiSettings).where(eq(aiSettings.workspaceId, workspaceId));
  return row?.revision;
}

function revealed(config: Awaited<ReturnType<ApiCore['loadAiConfig']>>, provider: 'anthropic' | 'openai' | 'google' | 'ollama'): string | null {
  const stored = config.credentials[provider];
  return stored?.state === 'ok' ? stored.secret.reveal() : null;
}

describe('AI settings of the workspace', () => {
  it('[core:ai-config-write] setting, changing and removing the key bump the revision and write the activity without the value; the read decrypts the current key', async () => {
    const first = newSecret();
    const second = newSecret();

    const saved = await core.setAiCredential(fx.ctx, 'anthropic', { secret: first }, key());
    expect(saved.replayed).toBe(false);
    expect(saved.response.provider).toBe('anthropic');
    expect(Date.parse(saved.response.setAt ?? '')).toBeGreaterThan(Date.now() - 60_000);
    expect(await revisionOf()).toBe(1);
    expect(revealed(await core.loadAiConfig(fx.ctx), 'anthropic')).toBe(first);

    await core.setAiCredential(fx.ctx, 'anthropic', { secret: second }, key());
    expect(await revisionOf()).toBe(2);
    const loaded = await core.loadAiConfig(fx.ctx);
    expect(revealed(loaded, 'anthropic')).toBe(second);
    expect(loaded).toMatchObject({ workspaceId: fx.workspaceId, revision: 2, secretsKey: 'configured', appModels: { cloud: null, local: null } });

    const removed = await core.removeAiCredential(fx.ctx, 'anthropic', key());
    expect(removed.response).toEqual({ provider: 'anthropic', setAt: null });
    expect(await revisionOf()).toBe(3);
    expect((await core.loadAiConfig(fx.ctx)).credentials).toEqual({});

    expect(await settingsActivities()).toEqual([
      { operation: 'set_ai_credential', itemId: null, actorId: fx.actorId, before: { provider: 'anthropic', source: null }, after: { provider: 'anthropic', source: 'workspace' }, revision: null, sessionId: null },
      { operation: 'set_ai_credential', itemId: null, actorId: fx.actorId, before: { provider: 'anthropic', source: 'workspace' }, after: { provider: 'anthropic', source: 'workspace' }, revision: null, sessionId: null },
      { operation: 'remove_ai_credential', itemId: null, actorId: fx.actorId, before: { provider: 'anthropic', source: 'workspace' }, after: { provider: 'anthropic', source: null }, revision: null, sessionId: null },
    ]);
  });

  it('[core:ai-config-write] the same Idempotency-Key returns the stored response, without writing again; with another request it is a conflict', async () => {
    const secret = newSecret();
    const same = key();

    const first = await core.setAiCredential(fx.ctx, 'openai', { secret }, same);
    const again = await core.setAiCredential(fx.ctx, 'openai', { secret }, same);

    expect(again).toEqual({ response: first.response, replayed: true });
    expect(await revisionOf()).toBe(1);
    expect(await settingsActivities()).toHaveLength(1);
    expect(await domainErrorOf(core.setAiCredential(fx.ctx, 'openai', { secret: newSecret() }, same))).toEqual({ kind: 'conflict', reason: 'idempotency' });

    const removal = key();
    await core.removeAiCredential(fx.ctx, 'openai', removal);
    expect(await core.removeAiCredential(fx.ctx, 'openai', removal)).toEqual({ response: { provider: 'openai', setAt: null }, replayed: true });
    expect(await revisionOf()).toBe(2);
  });

  it('[core:ai-config-write] removing what does not exist answers without activity and without bumping the revision (with and without the settings row)', async () => {
    expect((await core.removeAiCredential(fx.ctx, 'google', key())).response).toEqual({ provider: 'google', setAt: null });
    expect(await revisionOf()).toBeUndefined();

    await core.setAiCredential(fx.ctx, 'anthropic', { secret: newSecret() }, key());
    expect((await core.removeAiCredential(fx.ctx, 'google', key())).response).toEqual({ provider: 'google', setAt: null });
    expect(await revisionOf()).toBe(1);
    expect((await settingsActivities()).map((entry) => entry.operation)).toEqual(['set_ai_credential']);
  });

  it('[core:secret-never-plaintext-in-database] after writing, no column of activity, idempotency_keys and ai_credentials contains the secret or a 12-character fragment of it', async () => {
    const keySecret = newSecret();
    const urlSecret = `http://user:password-${randomUUID()}@ollama.local:11434`;
    await core.setAiCredential(fx.ctx, 'anthropic', { secret: keySecret }, key());
    await core.setAiCredential(fx.ctx, 'ollama', { secret: urlSecret }, key());
    await core.setAiCredential(fx.ctx, 'anthropic', { secret: keySecret }, key());
    await core.removeAiCredential(fx.ctx, 'anthropic', key());
    await core.setAiCredential(fx.ctx, 'anthropic', { secret: keySecret }, key());

    const hashes = (await testDb.db.select({ hash: idempotencyKeys.requestHash }).from(idempotencyKeys).where(eq(idempotencyKeys.workspaceId, fx.workspaceId))).map((row) => row.hash);
    const viaDigest = requestHash('set_ai_credential', { provider: 'anthropic', secretDigest: createSecretsKey(secretsKeyBytes).digest(keySecret) });
    expect(hashes).toContain(viaDigest);
    expect(hashes).not.toContain(requestHash('set_ai_credential', { provider: 'anthropic', secret: keySecret }));
    expect(hashes).not.toContain(requestHash('set_ai_credential', { provider: 'anthropic', secretDigest: keySecret }));

    const rows = [
      ...(await testDb.db.select().from(activity).where(eq(activity.workspaceId, fx.workspaceId))),
      ...(await testDb.db.select().from(idempotencyKeys).where(eq(idempotencyKeys.workspaceId, fx.workspaceId))),
      ...(await testDb.db.select().from(aiCredentials).where(eq(aiCredentials.workspaceId, fx.workspaceId))),
    ];
    expect(rows.length).toBeGreaterThanOrEqual(12);
    const columns = rows.flatMap((row) => Object.values(row));
    const texts = columns.flatMap((value) => (Buffer.isBuffer(value) ? [value.toString('utf8'), value.toString('latin1'), value.toString('hex'), value.toString('base64')] : [JSON.stringify(value)]));
    for (const secret of [keySecret, urlSecret]) {
      for (let start = 0; start + 12 <= secret.length; start += 1) {
        const fragment = secret.slice(start, start + 12);
        for (const text of texts) expect(text.includes(fragment), fragment).toBe(false);
      }
    }
  });

  it('[core:secret-key-swapped] with another secrets key the stored key comes back `unreadable`, and so does it without the secrets key; saving without it gives SecretsUnavailableError and removing keeps working', async () => {
    await core.setAiCredential(fx.ctx, 'google', { secret: newSecret() }, key());

    const otherKey = createCore(testDb.db, { secretsKey: createSecretsKey(randomBytes(32)) });
    const withoutKey = createCore(testDb.db);
    const sameKey = createCore(testDb.db, { secretsKey: createSecretsKey(secretsKeyBytes) });

    const unreadable = (await otherKey.loadAiConfig(fx.ctx)).credentials.google;
    expect(unreadable?.state).toBe('unreadable');
    expect(unreadable !== undefined && !('secret' in unreadable)).toBe(true);
    expect(await withoutKey.loadAiConfig(fx.ctx)).toMatchObject({ secretsKey: 'missing', credentials: { google: { state: 'unreadable' } } });
    expect((await sameKey.loadAiConfig(fx.ctx)).credentials.google?.state).toBe('ok');

    await expect(withoutKey.setAiCredential(fx.ctx, 'openai', { secret: newSecret() }, key())).rejects.toBeInstanceOf(SecretsUnavailableError);
    expect(await revisionOf()).toBe(1);
    expect((await withoutKey.removeAiCredential(fx.ctx, 'google', key())).response).toEqual({ provider: 'google', setAt: null });
    expect(await revisionOf()).toBe(2);
  });

  it('[core:ai-config-agent-refused] the agent gets forbidden on the three writes, writing nothing; the invalid request is validation without the value', async () => {
    const agentCtx = { workspaceId: fx.workspaceId, actorId: fx.agentActorId };
    const secret = newSecret();

    expect(await domainErrorOf(core.setAiCredential(agentCtx, 'anthropic', { secret }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.removeAiCredential(agentCtx, 'anthropic', key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.setAiAppModels(agentCtx, { cloud: null, local: null }, key()))).toEqual({ kind: 'forbidden' });
    expect(await revisionOf()).toBeUndefined();
    expect(await settingsActivities()).toEqual([]);
    expect(await testDb.db.select().from(idempotencyKeys).where(and(eq(idempotencyKeys.workspaceId, fx.workspaceId), inArray(idempotencyKeys.operation, OPERATIONS)))).toEqual([]);

    const invalid = await domainErrorOf(core.setAiCredential(fx.ctx, 'fake', { secret }, key()));
    expect(invalid).toEqual({ kind: 'validation', issues: [{ path: ['provider'], code: 'provider_without_credential' }] });
    const badKey = await domainErrorOf(core.setAiCredential(fx.ctx, 'openai', { secret: `with space ${secret}` }, key()));
    expect(badKey).toEqual({ kind: 'validation', issues: [{ path: ['secret'], code: 'invalid_key' }] });
    expect(JSON.stringify(badKey)).not.toContain(secret);
  });

  it('[core:action-models] setAiAppModels writes and returns what was stored, the read brings the models, and nothing changes without activity', async () => {
    const chosen = { cloud: { provider: 'anthropic' as const, model: 'claude-haiku-5-5' }, local: null };

    expect(await core.setAiAppModels(fx.ctx, { cloud: null, local: null }, key())).toEqual({ response: { cloud: null, local: null }, replayed: false });
    expect(await revisionOf()).toBe(0);

    expect((await core.setAiAppModels(fx.ctx, chosen, key())).response).toEqual(chosen);
    expect(await revisionOf()).toBe(1);
    expect((await core.loadAiConfig(fx.ctx)).appModels).toEqual(chosen);

    expect((await core.setAiAppModels(fx.ctx, chosen, key())).response).toEqual(chosen);
    expect(await revisionOf()).toBe(1);

    const both = { cloud: null, local: { provider: 'ollama' as const, model: 'gemma4' } };
    await core.setAiAppModels(fx.ctx, both, key());
    expect(await revisionOf()).toBe(2);
    expect((await core.loadAiConfig(fx.ctx)).appModels).toEqual(both);

    expect(await settingsActivities()).toEqual([
      { operation: 'set_ai_app_models', itemId: null, actorId: fx.actorId, before: { cloud: null, local: null }, after: chosen, revision: null, sessionId: null },
      { operation: 'set_ai_app_models', itemId: null, actorId: fx.actorId, before: chosen, after: both, revision: null, sessionId: null },
    ]);
  });

  it('[core:action-models] after a key is saved (a row without models), choosing the model bumps the revision; the read with nothing saved has revision 0', async () => {
    const other = await createCoreFixture(testDb.db, 'Workspace without settings');
    expect(await core.loadAiConfig(other.ctx)).toEqual({ workspaceId: other.workspaceId, revision: 0, secretsKey: 'configured', credentials: {}, appModels: { cloud: null, local: null }, brainAbilities: DEFAULT_BRAIN_ABILITIES });

    await core.setAiCredential(fx.ctx, 'openai', { secret: newSecret() }, key());
    await core.setAiAppModels(fx.ctx, { cloud: { provider: 'openai', model: 'gpt-6-luna' }, local: null }, key());

    expect(await revisionOf()).toBe(2);
    expect(await domainErrorOf(core.setAiAppModels(fx.ctx, { cloud: { provider: 'openai', model: '' }, local: null }, key()))).toMatchObject({ kind: 'validation' });
  });

  it('[core:secret-key-swapped] openCore takes the secrets key as the third parameter; without it, the stored key comes back `unreadable`', async () => {
    const secret = newSecret();
    await core.setAiCredential(fx.ctx, 'openai', { secret }, key());
    const withKey = openCore(testDb.connectionString, { max: 2 }, { secretsKey: createSecretsKey(secretsKeyBytes) });
    const without = openCore(testDb.connectionString, { max: 2 });
    try {
      expect(revealed(await withKey.core.loadAiConfig(fx.ctx), 'openai')).toBe(secret);
      expect((await without.core.loadAiConfig(fx.ctx)).credentials.openai?.state).toBe('unreadable');
    } finally {
      await withKey.close();
      await without.close();
    }
  });

  it('[core:concurrent-ai-config] on the first write, simultaneous model writes queue up: the activity chains the before with the previous after, and the identical request does not write twice', async () => {
    const cloud = { provider: 'anthropic' as const, model: 'claude-haiku-5-5' };
    const local = { provider: 'ollama' as const, model: 'gemma4' };
    for (let round = 0; round < 4; round += 1) {
      const same = await createCoreFixture(testDb.db, 'Same concurrent workspace');
      await Promise.all([core.setAiAppModels(same.ctx, { cloud, local: null }, key()), core.setAiAppModels(same.ctx, { cloud, local: null }, key())]);
      expect(await settingsActivities(same.workspaceId)).toHaveLength(1);
      expect(await revisionOf(same.workspaceId)).toBe(1);

      const different = await createCoreFixture(testDb.db, 'Different concurrent workspace');
      await Promise.all([core.setAiAppModels(different.ctx, { cloud, local: null }, key()), core.setAiAppModels(different.ctx, { cloud: null, local }, key())]);
      const [first, second] = await settingsActivities(different.workspaceId);
      expect(first?.before).toEqual({ cloud: null, local: null });
      expect(second?.before).toEqual(first?.after);
      expect(await revisionOf(different.workspaceId)).toBe(2);
    }
  });

  it('[core:secret-size-in-domain] an address that would go past the database limit after encryption gives validation, writing nothing', async () => {
    const multibyte = `http://ollama.local/${'€'.repeat(1400)}`;
    expect(await domainErrorOf(core.setAiCredential(fx.ctx, 'ollama', { secret: multibyte }, key()))).toEqual({ kind: 'validation', issues: [{ path: ['secret'], code: 'invalid_url' }] });
    expect(await domainErrorOf(core.setAiCredential(fx.ctx, 'ollama', { secret: ' http://ollama.local\n' }, key()))).toEqual({ kind: 'validation', issues: [{ path: ['secret'], code: 'invalid_url' }] });
    expect(await revisionOf()).toBeUndefined();
  });
});
