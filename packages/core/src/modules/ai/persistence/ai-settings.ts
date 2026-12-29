import {
  AiAppModelsWrite,
  BRAIN_ABILITY_OFF,
  forbidden,
  SET_BRAIN_ABILITY_OPERATION,
  SetBrainAbilityResponse,
  AiCredentialProvider,
  AiCredentialWrite,
  AiProviderId,
  REMOVE_AI_CREDENTIAL_OPERATION,
  SET_AI_APP_MODELS_OPERATION,
  SET_AI_CREDENTIAL_OPERATION,
  type AiStoredCredential,
  type AiStoredModel,
  type AiWorkspaceConfig,
  type BrainAbilityGroup,
  type ExecutionContext,
  type ExecutionContextInput,
} from '@physalis/contracts';
import { activity, aiCredentials, aiSettings, type Database } from '@physalis/db';
import { ATTRIBUTES, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  brainAbilitiesOf,
  brainAbilityColumnsOf,
  brainAbilityOn,
  normalizeAiAppModels,
  normalizeBrainAbilityInput,
  parseCredentialProvider,
  parseCredentialSecret,
  sameAppModels,
  withBrainAbility,
} from '../domain/ai-settings.ts';
import { DomainFailure, parseContext } from '../../../shared/domain/index.ts';
import { SecretsUnavailableError, type OpenedSecret, type SecretsKey } from '../../../shared/domain/index.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const BRAIN_COLUMNS = {
  brainEditTasks: aiSettings.brainEditTasks,
  brainAttachFiles: aiSettings.brainAttachFiles,
  brainEditDocs: aiSettings.brainEditDocs,
  brainArchiveDocs: aiSettings.brainArchiveDocs,
  brainStructure: aiSettings.brainStructure,
};

function selectLocked(tx: Transaction, ctx: ExecutionContext) {
  return tx
    .select({
      cloudProvider: aiSettings.appCloudProvider,
      cloudModel: aiSettings.appCloudModel,
      localProvider: aiSettings.appLocalProvider,
      localModel: aiSettings.appLocalModel,
      ...BRAIN_COLUMNS,
    })
    .from(aiSettings)
    .where(eq(aiSettings.workspaceId, ctx.workspaceId))
    .for('update');
}

const LockedRow = z.object({
  cloudProvider: z.string().nullable(),
  cloudModel: z.string().nullable(),
  localProvider: z.string().nullable(),
  localModel: z.string().nullable(),
  brainEditTasks: z.boolean(),
  brainAttachFiles: z.boolean(),
  brainEditDocs: z.boolean(),
  brainArchiveDocs: z.boolean(),
  brainStructure: z.boolean(),
});

async function ensureAndLockSettings(tx: Transaction, ctx: ExecutionContext) {
  await tx.insert(aiSettings).values({ workspaceId: ctx.workspaceId, updatedByActorId: ctx.actorId }).onConflictDoNothing();
  return LockedRow.parse((await selectLocked(tx, ctx))[0]);
}

async function bumpRevision(tx: Transaction, ctx: ExecutionContext): Promise<void> {
  await tx
    .update(aiSettings)
    .set({ revision: sql`${aiSettings.revision} + 1`, updatedAt: sql`now()`, updatedByActorId: ctx.actorId })
    .where(eq(aiSettings.workspaceId, ctx.workspaceId));
}

function storedModel(provider: string | null, model: string | null): AiStoredModel | null {
  return provider === null || model === null ? null : { provider: AiProviderId.parse(provider), model };
}

const Returned = z.object({ setAt: z.date() });

const UNREADABLE: OpenedSecret = { state: 'unreadable' };

function requireSecretsKey(secretsKey: SecretsKey | undefined): SecretsKey {
  if (secretsKey === undefined) throw new SecretsUnavailableError();
  return secretsKey;
}

function credentialWhere(ctx: ExecutionContext, provider: AiCredentialProvider) {
  return and(eq(aiCredentials.workspaceId, ctx.workspaceId), eq(aiCredentials.provider, provider));
}

export function setAiCredentialOutcome(
  db: Database,
  secretsKey: SecretsKey | undefined,
  context: ExecutionContextInput,
  providerInput: unknown,
  input: unknown,
  idempotencyKey: string,
): Promise<{ response: AiCredentialWrite; replayed: boolean }> {
  let secret = '';
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.aiCredentialSet,
      operation: SET_AI_CREDENTIAL_OPERATION,
      normalize: () => {
        const provider = parseCredentialProvider(providerInput);
        secret = parseCredentialSecret(provider, input);
        return { provider, secretDigest: requireSecretsKey(secretsKey).digest(secret) };
      },
      responseSchema: AiCredentialWrite,
      run: async (tx, ctx, request, traceId, span) => {
        span.setAttribute(ATTRIBUTES.aiProvider, request.provider);
        await ensureAndLockSettings(tx, ctx);
        const [existing] = await tx.select({ provider: aiCredentials.provider }).from(aiCredentials).where(credentialWhere(ctx, request.provider)).for('update');
        const sealed = requireSecretsKey(secretsKey).seal({ workspaceId: ctx.workspaceId, provider: request.provider }, secret);
        const values = { ...sealed, setAt: sql`now()`, setByActorId: ctx.actorId };
        const rows = await tx
          .insert(aiCredentials)
          .values({ workspaceId: ctx.workspaceId, provider: request.provider, ...values })
          .onConflictDoUpdate({ target: [aiCredentials.workspaceId, aiCredentials.provider], set: values })
          .returning({ setAt: aiCredentials.setAt });
        await bumpRevision(tx, ctx);
        await tx.insert(activity).values({
          workspaceId: ctx.workspaceId,
          actorId: ctx.actorId,
          operation: SET_AI_CREDENTIAL_OPERATION,
          itemId: null,
          before: { provider: request.provider, source: existing === undefined ? null : 'workspace' },
          after: { provider: request.provider, source: 'workspace' },
          revision: null,
          traceId,
          sessionId: null,
        });
        return AiCredentialWrite.parse({ provider: request.provider, setAt: Returned.parse(rows[0]).setAt.toISOString() });
      },
    },
    FEATURES.ai,
  );
}

export function removeAiCredentialOutcome(
  db: Database,
  context: ExecutionContextInput,
  providerInput: unknown,
  idempotencyKey: string,
): Promise<{ response: AiCredentialWrite; replayed: boolean }> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.aiCredentialRemove,
      operation: REMOVE_AI_CREDENTIAL_OPERATION,
      normalize: () => ({ provider: parseCredentialProvider(providerInput) }),
      responseSchema: AiCredentialWrite,
      run: async (tx, ctx, request, traceId, span) => {
        span.setAttribute(ATTRIBUTES.aiProvider, request.provider);
        const response = AiCredentialWrite.parse({ provider: request.provider, setAt: null });
        if ((await selectLocked(tx, ctx)).length === 0) return response;
        const removed = await tx.delete(aiCredentials).where(credentialWhere(ctx, request.provider)).returning({ provider: aiCredentials.provider });
        if (removed.length === 0) return response;
        await bumpRevision(tx, ctx);
        await tx.insert(activity).values({
          workspaceId: ctx.workspaceId,
          actorId: ctx.actorId,
          operation: REMOVE_AI_CREDENTIAL_OPERATION,
          itemId: null,
          before: { provider: request.provider, source: 'workspace' },
          after: { provider: request.provider, source: null },
          revision: null,
          traceId,
          sessionId: null,
        });
        return response;
      },
    },
    FEATURES.ai,
  );
}

export function setAiAppModelsOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: unknown,
  idempotencyKey: string,
): Promise<{ response: AiAppModelsWrite; replayed: boolean }> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.aiAppModelsSet,
      operation: SET_AI_APP_MODELS_OPERATION,
      normalize: () => normalizeAiAppModels(input),
      responseSchema: AiAppModelsWrite,
      run: async (tx, ctx, request, traceId) => {
        const row = await ensureAndLockSettings(tx, ctx);
        const current: AiAppModelsWrite = { cloud: storedModel(row.cloudProvider, row.cloudModel), local: storedModel(row.localProvider, row.localModel) };
        if (sameAppModels(current, request)) return AiAppModelsWrite.parse(current);
        await tx
          .update(aiSettings)
          .set({
            appCloudProvider: request.cloud?.provider ?? null,
            appCloudModel: request.cloud?.model ?? null,
            appLocalProvider: request.local?.provider ?? null,
            appLocalModel: request.local?.model ?? null,
          })
          .where(eq(aiSettings.workspaceId, ctx.workspaceId));
        await bumpRevision(tx, ctx);
        await tx.insert(activity).values({
          workspaceId: ctx.workspaceId,
          actorId: ctx.actorId,
          operation: SET_AI_APP_MODELS_OPERATION,
          itemId: null,
          before: current,
          after: request,
          revision: null,
          traceId,
          sessionId: null,
        });
        return AiAppModelsWrite.parse(request);
      },
    },
    FEATURES.ai,
  );
}

export function setBrainAbilityOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: unknown,
  idempotencyKey: string,
): Promise<{ response: SetBrainAbilityResponse; replayed: boolean }> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.aiBrainAbilitySet,
      operation: SET_BRAIN_ABILITY_OPERATION,
      normalize: () => normalizeBrainAbilityInput(input),
      responseSchema: SetBrainAbilityResponse,
      run: async (tx, ctx, request, traceId) => {
        const current = brainAbilitiesOf(await ensureAndLockSettings(tx, ctx));
        if (brainAbilityOn(current, request.group) === request.enabled) return SetBrainAbilityResponse.parse({ brainAbilities: current });
        const next = withBrainAbility(current, request.group, request.enabled);
        await tx.update(aiSettings).set(brainAbilityColumnsOf(next)).where(eq(aiSettings.workspaceId, ctx.workspaceId));
        await bumpRevision(tx, ctx);
        await tx.insert(activity).values({
          workspaceId: ctx.workspaceId,
          actorId: ctx.actorId,
          operation: SET_BRAIN_ABILITY_OPERATION,
          itemId: null,
          before: { group: request.group, enabled: !request.enabled },
          after: { group: request.group, enabled: request.enabled },
          revision: null,
          traceId,
          sessionId: null,
        });
        return SetBrainAbilityResponse.parse({ brainAbilities: next });
      },
    },
    FEATURES.ai,
  );
}

export async function assertBrainAbility(tx: Transaction, workspaceId: string, group: BrainAbilityGroup): Promise<void> {
  const [row] = await tx.select(BRAIN_COLUMNS).from(aiSettings).where(eq(aiSettings.workspaceId, workspaceId)).for('share');
  if (!brainAbilityOn(brainAbilitiesOf(row), group)) throw new DomainFailure(forbidden(BRAIN_ABILITY_OFF));
}

export async function loadAiConfig(db: Database, secretsKey: SecretsKey | undefined, context: ExecutionContextInput): Promise<AiWorkspaceConfig> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.aiSettingsLoad, spanAttributes(ctx, FEATURES.ai), async (span) =>
    inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const rows = await tx
        .select({ settings: aiSettings, credential: aiCredentials })
        .from(aiSettings)
        .leftJoin(aiCredentials, eq(aiCredentials.workspaceId, aiSettings.workspaceId))
        .where(eq(aiSettings.workspaceId, ctx.workspaceId));
      const credentials: Partial<Record<AiCredentialProvider, AiStoredCredential>> = {};
      for (const { credential } of rows) {
        if (credential === null) continue;
        const provider = AiCredentialProvider.parse(credential.provider);
        const setAt = credential.setAt.toISOString();
        const opened = secretsKey === undefined ? UNREADABLE : secretsKey.open({ workspaceId: ctx.workspaceId, provider }, credential);
        credentials[provider] = opened.state === 'ok' ? { state: 'ok', secret: opened.secret, setAt } : { state: 'unreadable', setAt };
      }
      span.setAttribute(ATTRIBUTES.aiResultCount, Object.keys(credentials).length);
      const settings = rows[0]?.settings;
      return {
        workspaceId: ctx.workspaceId,
        revision: settings?.revision ?? 0,
        secretsKey: secretsKey === undefined ? 'missing' : 'configured',
        credentials,
        appModels: {
          cloud: storedModel(settings?.appCloudProvider ?? null, settings?.appCloudModel ?? null),
          local: storedModel(settings?.appLocalProvider ?? null, settings?.appLocalModel ?? null),
        },
        brainAbilities: brainAbilitiesOf(settings),
      };
    }),
  );
}
