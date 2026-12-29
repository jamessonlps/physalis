import { DEFAULT_BRAIN_ABILITIES } from '@physalis/contracts';
import { activity, aiSettings } from '@physalis/db';
import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import { createCoreFixture, domainErrorOf, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { and, asc, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { setBrainAbilityOutcome } from './ai-settings.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the Brain switches');
});

const key = () => randomUUID();

const settingsOf = async () =>
  (
    await testDb.db
      .select({ revision: aiSettings.revision, structure: aiSettings.brainStructure, editTasks: aiSettings.brainEditTasks })
      .from(aiSettings)
      .where(eq(aiSettings.workspaceId, fx.workspaceId))
  )[0];
const activities = () =>
  testDb.db
    .select({ operation: activity.operation, actorId: activity.actorId, before: activity.before, after: activity.after, revision: activity.revision, itemId: activity.itemId })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'set_brain_ability')))
    .orderBy(asc(activity.createdAt), asc(activity.id));

describe('[core:brain-abilities] what the Brain can do', () => {
  it('[core:brain-abilities] without a row everything is on; the same value without a row creates the row at revision 0 without activity', async () => {
    expect((await core.loadAiConfig(fx.ctx)).brainAbilities).toEqual(DEFAULT_BRAIN_ABILITIES);
    expect(await settingsOf()).toBeUndefined();
    const same = await core.setBrainAbility(fx.ctx, { group: 'structure', enabled: true }, key());
    expect(same).toEqual({ response: { brainAbilities: DEFAULT_BRAIN_ABILITIES }, replayed: false });
    expect(await settingsOf()).toEqual({ revision: 0, structure: true, editTasks: true });
    expect(await activities()).toEqual([]);
  });

  it('[core:brain-abilities] a different value bumps the revision and writes the activity; the same one writes nothing; the repetition is idempotent', async () => {
    const requestKey = key();
    const off = await core.setBrainAbility(fx.ctx, { group: 'structure', enabled: false }, requestKey);
    expect(off).toEqual({ response: { brainAbilities: { ...DEFAULT_BRAIN_ABILITIES, structure: false } }, replayed: false });
    expect(await settingsOf()).toEqual({ revision: 1, structure: false, editTasks: true });
    expect(await core.setBrainAbility(fx.ctx, { group: 'structure', enabled: false }, requestKey)).toEqual({ ...off, replayed: true });
    expect(await domainErrorOf(core.setBrainAbility(fx.ctx, { group: 'structure', enabled: true }, requestKey))).toMatchObject({ kind: 'conflict', reason: 'idempotency' });

    await core.setBrainAbility(fx.ctx, { group: 'structure', enabled: false }, key());
    expect((await settingsOf())?.revision).toBe(1);
    await core.setBrainAbility(fx.ctx, { group: 'edit_tasks', enabled: false }, key());
    await core.setBrainAbility(fx.ctx, { group: 'structure', enabled: true }, key());
    expect(await settingsOf()).toEqual({ revision: 3, structure: true, editTasks: false });
    expect(await activities()).toEqual([
      { operation: 'set_brain_ability', actorId: fx.actorId, before: { group: 'structure', enabled: true }, after: { group: 'structure', enabled: false }, revision: null, itemId: null },
      { operation: 'set_brain_ability', actorId: fx.actorId, before: { group: 'edit_tasks', enabled: true }, after: { group: 'edit_tasks', enabled: false }, revision: null, itemId: null },
      { operation: 'set_brain_ability', actorId: fx.actorId, before: { group: 'structure', enabled: false }, after: { group: 'structure', enabled: true }, revision: null, itemId: null },
    ]);
    expect((await core.loadAiConfig(fx.ctx)).brainAbilities).toEqual({ ...DEFAULT_BRAIN_ABILITIES, editTasks: false });
  });

  it('[core:brain-abilities] the agent is refused and an unknown group is validation, without writing', async () => {
    expect(await domainErrorOf(core.setBrainAbility({ ...fx.ctx, actorId: fx.agentActorId }, { group: 'structure', enabled: false }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(setBrainAbilityOutcome(testDb.db, fx.ctx, { group: 'rename', enabled: false }, key()))).toMatchObject({ kind: 'validation' });
    expect(await settingsOf()).toBeUndefined();
    expect(await activities()).toEqual([]);
  });

  it('[core:brain-abilities] the span ai_brain_ability.set carries the workspace and the feature, never the group or the value', async () => {
    exporter.reset();
    await core.setBrainAbility(fx.ctx, { group: 'archive_docs', enabled: false }, key());
    const spans = exporter.getFinishedSpans().filter((span) => span.name === 'ai_brain_ability.set');
    expect(spans).toHaveLength(1);
    const [span] = spans;
    expect(span?.attributes).toMatchObject({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'ai' });
    for (const attribute of Object.keys(span?.attributes ?? {})) expect(ALLOWED_ATTRIBUTES.has(attribute)).toBe(true);
    const text = JSON.stringify({ attributes: span?.attributes, events: span?.events });
    expect(text).not.toContain('archive_docs');
    expect(text).not.toContain('false');
  });
});
