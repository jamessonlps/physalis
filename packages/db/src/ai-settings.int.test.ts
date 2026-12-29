import { createUserActor, createWorkspace, expectPostgresRefusal, openTestDb, PG_ERROR, type TestDb } from '@physalis/testing';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { aiCredentials, aiSettings } from './schema/index.ts';

let testDb: TestDb;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

const db = () => testDb.db;
const { checkViolation, foreignKeyViolation, uniqueViolation } = PG_ERROR;

async function workspaceWithActor() {
  const workspace = await createWorkspace(db());
  const { actor } = await createUserActor(db(), { workspaceId: workspace.id });
  return { workspaceId: workspace.id, actorId: actor.id };
}

function credential(workspaceId: string, actorId: string, overrides: Partial<typeof aiCredentials.$inferInsert> = {}): typeof aiCredentials.$inferInsert {
  return {
    workspaceId,
    provider: 'anthropic',
    ciphertext: randomBytes(40),
    nonce: randomBytes(12),
    tag: randomBytes(16),
    keyFingerprint: randomBytes(16).toString('hex'),
    scheme: 1,
    setByActorId: actorId,
    ...overrides,
  };
}

describe('AI configuration in the database', () => {
  it('[db:ai-config-composite-fk] the database refuses a credential from another workspace (without its configuration) and an actor from another workspace, in the credential and in the configuration', async () => {
    const mine = await workspaceWithActor();
    const other = await workspaceWithActor();
    await db().insert(aiSettings).values({ workspaceId: mine.workspaceId, updatedByActorId: mine.actorId });

    await expect(db().insert(aiCredentials).values(credential(mine.workspaceId, mine.actorId))).resolves.toBeDefined();
    await expectPostgresRefusal(db().insert(aiCredentials).values(credential(other.workspaceId, other.actorId)), { code: foreignKeyViolation, constraint: 'ai_credentials_settings_fk' });
    await expectPostgresRefusal(db().insert(aiCredentials).values(credential(mine.workspaceId, other.actorId, { provider: 'openai' })), {
      code: foreignKeyViolation,
      constraint: 'ai_credentials_set_by_fk',
    });
    await expectPostgresRefusal(db().insert(aiSettings).values({ workspaceId: other.workspaceId, updatedByActorId: mine.actorId }), {
      code: foreignKeyViolation,
      constraint: 'ai_settings_updated_by_fk',
    });
    await expectPostgresRefusal(db().insert(aiCredentials).values(credential(mine.workspaceId, mine.actorId)), { code: uniqueViolation, constraint: 'ai_credentials_pk' });
  });

  it('[db:ai-config-rules] the provider, the sizes of the encrypted text, nonce and tag, the fingerprint and the schema are checked', async () => {
    const { workspaceId, actorId } = await workspaceWithActor();
    await db().insert(aiSettings).values({ workspaceId, updatedByActorId: actorId });
    const refused: Array<[Partial<typeof aiCredentials.$inferInsert>, string]> = [
      [{ provider: 'fake' }, 'ai_credentials_provider_check'],
      [{ ciphertext: Buffer.alloc(0) }, 'ai_credentials_ciphertext_check'],
      [{ ciphertext: randomBytes(4097) }, 'ai_credentials_ciphertext_check'],
      [{ nonce: randomBytes(11) }, 'ai_credentials_nonce_check'],
      [{ tag: randomBytes(15) }, 'ai_credentials_tag_check'],
      [{ keyFingerprint: 'A'.repeat(32) }, 'ai_credentials_fingerprint_check'],
      [{ scheme: 2 }, 'ai_credentials_scheme_check'],
    ];
    for (const [overrides, constraint] of refused) {
      await expectPostgresRefusal(db().insert(aiCredentials).values(credential(workspaceId, actorId, { provider: 'google', ...overrides })), { code: checkViolation, constraint });
    }
    await expect(db().insert(aiCredentials).values(credential(workspaceId, actorId, { provider: 'ollama', ciphertext: randomBytes(4096) }))).resolves.toBeDefined();
  });

  it('[db:ai-config-rules] the chosen model is either the all-null pair or the all-filled pair, with an id of 1 to 100 characters, and the revision is not negative', async () => {
    const insert = async (values: Partial<typeof aiSettings.$inferInsert>) => {
      const { workspaceId, actorId } = await workspaceWithActor();
      return db().insert(aiSettings).values({ workspaceId, updatedByActorId: actorId, ...values });
    };

    await expect(insert({ appCloudProvider: 'anthropic', appCloudModel: 'claude-haiku-5-5', appLocalProvider: 'ollama', appLocalModel: 'gemma4' })).resolves.toBeDefined();
    await expectPostgresRefusal(insert({ appCloudProvider: 'anthropic' }), { code: checkViolation, constraint: 'ai_settings_app_cloud_pair_check' });
    await expectPostgresRefusal(insert({ appLocalModel: 'gemma4' }), { code: checkViolation, constraint: 'ai_settings_app_local_pair_check' });
    await expectPostgresRefusal(insert({ appCloudProvider: 'anthropic', appCloudModel: 'm'.repeat(101) }), { code: checkViolation, constraint: 'ai_settings_app_cloud_model_check' });
    await expectPostgresRefusal(insert({ appLocalProvider: 'Ollama', appLocalModel: 'gemma4' }), { code: checkViolation, constraint: 'ai_settings_app_local_provider_check' });
    await expectPostgresRefusal(insert({ revision: -1 }), { code: checkViolation, constraint: 'ai_settings_revision_check' });
  });
});
