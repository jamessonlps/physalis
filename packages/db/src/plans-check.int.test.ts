import { randomUUID } from 'node:crypto';
import { expectPostgresRefusal, openTestDb, PG_ERROR, queryRows } from '@physalis/testing';
import { describe, expect, it } from 'vitest';

const CONSTRAINT = 'mutation_plans_state_check';

interface Ids {
  readonly workspace: string;
  readonly person: string;
  readonly session: string;
  readonly agent: string;
}

async function insertScope(url: string): Promise<Ids> {
  const ids = { workspace: randomUUID(), user: randomUUID(), person: randomUUID(), agent: randomUUID(), session: randomUUID() };
  await queryRows(url, `INSERT INTO workspaces (id, name) VALUES ($1, 'Plans')`, [ids.workspace]);
  await queryRows(url, `INSERT INTO users (id, email) VALUES ($1, 'plans@example.test')`, [ids.user]);
  await queryRows(url, `INSERT INTO workspace_members (workspace_id, user_id) VALUES ($1, $2)`, [ids.workspace, ids.user]);
  await queryRows(url, `INSERT INTO actors (id, workspace_id, kind, user_id, name) VALUES ($1, $2, 'user', $3, 'Person')`, [ids.person, ids.workspace, ids.user]);
  await queryRows(url, `INSERT INTO actors (id, workspace_id, kind, name) VALUES ($1, $2, 'agent', 'Agent')`, [ids.agent, ids.workspace]);
  await queryRows(
    url,
    `INSERT INTO agent_sessions (id, workspace_id, agent_actor_id, authorized_by_user_id, name, started_at, expires_at)
     VALUES ($1, $2, $3, $4, 'Session', '2026-11-01T12:00:00Z', '2026-11-01T13:00:00Z')`,
    [ids.session, ids.workspace, ids.agent, ids.user],
  );
  return { workspace: ids.workspace, person: ids.person, session: ids.session, agent: ids.agent };
}

const CREATED_AT = '2026-11-01T12:00:00Z';
const DECIDED_AT = '2026-11-01T12:05:00Z';
const EXPIRES_AT = '2026-11-01T12:15:00Z';

type PlanState = 'pending' | 'applied' | 'rejected' | 'expired' | 'conflict' | 'failed';

interface PlanColumns {
  readonly state: PlanState;
  readonly decidedBy: string | null;
  readonly decidedAt: string | null;
  readonly outcome: unknown;
}

async function insertPlan(url: string, ids: Ids, columns: PlanColumns): Promise<string> {
  const id = randomUUID();
  const taskId = randomUUID();
  await queryRows(
    url,
    `INSERT INTO mutation_plans (id, workspace_id, session_id, agent_actor_id, kind, title, operations, labels, hash, state,
       created_at, expires_at, decided_by_actor_id, decided_at, outcome)
     VALUES ($1, $2, $3, $4, 'archive', $5, $6::jsonb, $7::jsonb, $8, $9, $10, $11, $12, $13, $14::jsonb)`,
    [
      id,
      ids.workspace,
      ids.session,
      ids.agent,
      `Plan ${columns.state}`,
      JSON.stringify([{ kind: 'archive', taskId, expectedRevision: 1, subtaskCount: 0 }]),
      JSON.stringify({ tasks: { [taskId]: { ref: 'TASK-1', title: 'Task' } }, lists: {}, statuses: {}, actors: {}, tags: {}, fields: {}, options: {} }),
      randomUUID().replaceAll('-', '').repeat(2),
      columns.state,
      CREATED_AT,
      EXPIRES_AT,
      columns.decidedBy,
      columns.decidedAt,
      columns.outcome === null ? null : JSON.stringify(columns.outcome),
    ],
  );
  return id;
}

function coreRows(ids: Ids): Record<PlanState, PlanColumns> {
  const decided = { decidedBy: ids.person, decidedAt: DECIDED_AT };
  return {
    pending: { state: 'pending', decidedBy: null, decidedAt: null, outcome: null },
    rejected: { state: 'rejected', ...decided, outcome: null },
    expired: { state: 'expired', ...decided, outcome: null },
    applied: { state: 'applied', ...decided, outcome: { kind: 'applied', operations: 1, tasks: 1, spawnedRefs: [] } },
    conflict: {
      state: 'conflict',
      ...decided,
      outcome: { kind: 'conflict', tasks: [{ taskId: randomUUID(), expectedRevision: 1, currentRevision: 2, archived: false, actorId: ids.person, at: DECIDED_AT }] },
    },
    failed: { state: 'failed', ...decided, outcome: { kind: 'failed', code: 'list_not_found' } },
  };
}

const CONSTRAINT_ROW = `SELECT convalidated FROM pg_constraint WHERE conname = '${CONSTRAINT}'`;

function forbidden(ids: Ids): readonly (readonly [string, PlanColumns])[] {
  const rows = coreRows(ids);
  return [
    ['pending with decider', { ...rows.pending, decidedBy: ids.person }],
    ['pending with decision date', { ...rows.pending, decidedAt: DECIDED_AT }],
    ['pending with outcome', { ...rows.pending, outcome: {} }],
    ['expired with outcome', { ...rows.expired, outcome: {} }],
    ['refused with outcome', { ...rows.rejected, outcome: {} }],
    ['expired without decider', { ...rows.expired, decidedBy: null }],
    ['refused without decider', { ...rows.rejected, decidedBy: null }],
    ['applied without decider', { ...rows.applied, decidedBy: null }],
    ['applied without outcome', { ...rows.applied, outcome: null }],
    ['conflict without outcome', { ...rows.conflict, outcome: null }],
    ['failure without date', { ...rows.failed, decidedAt: null }],
  ];
}

describe('[db:plans-check] the state check of mutation_plans', () => {
  it('[db:plans-check] accepts the six plans in the format of the core and refuses what the core never writes', async () => {
    const testDb = await openTestDb();
    try {
      const url = testDb.connectionString;
      const ids = await insertScope(url);

      expect(await queryRows(url, CONSTRAINT_ROW)).toEqual([{ convalidated: true }]);
      for (const columns of Object.values(coreRows(ids))) await expect(insertPlan(url, ids, columns)).resolves.toBeTypeOf('string');
      for (const [, columns] of forbidden(ids)) {
        await expectPostgresRefusal(insertPlan(url, ids, columns), { code: PG_ERROR.checkViolation, constraint: CONSTRAINT });
      }
    } finally {
      await testDb.dispose();
    }
  });
});
