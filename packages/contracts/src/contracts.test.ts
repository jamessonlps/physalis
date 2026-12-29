import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  AuthSession,
  CONTRACT_VERSION,
  CreateTaskInput,
  ERROR_CODES,
  EmailAddress,
  ErrorResponse,
  HealthReadyResponse,
  LoginInput,
  MeResponse,
  SESSION_TOKEN_PATTERN,
  CreateTaskResponse,
  ExecutionContext,
  ItemJobPayload,
  JOB_PAYLOAD_VERSION,
  ListId,
  SEARCH_LISTS_MAX,
  SearchTasksInput,
  TASK_PRIORITIES,
  TASK_TYPES,
  TaskId,
  TaskOutput,
  TaskPriority,
  TaskRef,
  TASK_CHANGE_FIELDS,
  REVISION_MAX,
  ReorderTaskInput,
  ReorderTaskResponse,
  UpdateTaskInput,
  UpdateTaskResponse,
} from './index.ts';

const ID = '019a0000-0000-7000-8000-000000001100';

const OUTPUT = {
  id: ID,
  workspaceId: ID,
  ref: 'TASK-1',
  title: 'Review it',
  descriptionMd: '',
  listId: ID,
  parentTaskId: null,
  statusId: ID,
  taskType: 'task',
  priority: null,
  startDate: null,
  dueDate: '2026-12-01',
  assigneeActorId: null,
  estimateMinutes: null,
  position: 'a0',
  revision: 1,
  authorActorId: ID,
  updatedByActorId: ID,
  createdAt: '2026-11-06T12:00:00.000Z',
  updatedAt: '2026-11-06T12:00:00.000Z',
  archivedAt: null,
};

describe('core contracts', () => {
  it('the contract version is a positive integer', () => {
    expect(Number.isInteger(CONTRACT_VERSION)).toBe(true);
    expect(CONTRACT_VERSION).toBeGreaterThanOrEqual(1);
  });

  it('the ref is TASK-<n> with no leading zeros, with the template literal type', () => {
    expect(TaskRef.parse('TASK-1')).toBe('TASK-1');
    expect(TaskRef.parse('TASK-907')).toBe('TASK-907');
    for (const value of ['TASK-0', 'TASK-01', 'task-1', 'TASK-1.5', 'TASK--1', 'DOC-1', 'TASK-']) {
      expect(TaskRef.safeParse(value).success).toBe(false);
    }
    expectTypeOf(TaskRef.parse('TASK-1')).toEqualTypeOf<`TASK-${number}`>();
  });

  it('branded IDs accept only UUID and do not mix in the compiler', () => {
    expect(ListId.safeParse('list').success).toBe(false);
    expectTypeOf(TaskId.parse(ID)).not.toEqualTypeOf(ListId.parse(ID));
  });

  it('the context requires workspace and actor; the trace, if present, is lowercase W3C', () => {
    expect(ExecutionContext.safeParse({ workspaceId: ID, actorId: ID, traceId: 'A'.repeat(32) }).success).toBe(false);
    expect(ExecutionContext.safeParse({ workspaceId: ID }).success).toBe(false);
  });

  it('the creation request drops unknown fields and trims the leading and trailing spaces of the title', () => {
    expect(CreateTaskInput.parse({ listId: ID, title: ' Review it ', trace_id: 'x' })).toEqual({ listId: ID, title: 'Review it' });
  });

  it('[contracts:type-and-priority] the five types and the three priorities are accepted, in the architecture order', () => {
    expect(TASK_TYPES).toEqual(['task', 'bug', 'improvement', 'research', 'milestone']);
    expect(TASK_PRIORITIES).toEqual(['urgent', 'high', 'normal']);
    for (const taskType of TASK_TYPES) {
      expect(CreateTaskInput.parse({ listId: ID, title: 'x', taskType }).taskType).toBe(taskType);
      expect(TaskOutput.parse({ ...OUTPUT, taskType }).taskType).toBe(taskType);
    }
    for (const priority of TASK_PRIORITIES) {
      expect(CreateTaskInput.parse({ listId: ID, title: 'x', priority }).priority).toBe(priority);
      expect(TaskPriority.parse(priority)).toBe(priority);
    }
  });

  it('[contracts:type-and-priority] the low priority and an unknown type are refused, on input and on output', () => {
    expect(CreateTaskInput.safeParse({ listId: ID, title: 'x', priority: 'low' }).success).toBe(false);
    expect(TaskOutput.safeParse({ ...OUTPUT, priority: 'low' }).success).toBe(false);
    expect(CreateTaskInput.safeParse({ listId: ID, title: 'x', taskType: 'epico' }).success).toBe(false);
    expect(TaskOutput.safeParse({ ...OUTPUT, taskType: 'epico' }).success).toBe(false);
    expect(TaskOutput.safeParse({ ...OUTPUT, taskType: null }).success).toBe(false);
  });

  it('[contracts:type-and-priority] taskType absent or null on input stays absent or null: the core normalizes it to task, and the output requires the type', () => {
    expect(CreateTaskInput.parse({ listId: ID, title: 'x' }).taskType).toBeUndefined();
    expect(CreateTaskInput.parse({ listId: ID, title: 'x', taskType: null }).taskType).toBeNull();
    expect(TaskOutput.safeParse({ ...OUTPUT, taskType: undefined }).success).toBe(false);
  });

  it('the task output has dates as ISO text with Z and refuses Date or another format', () => {
    expect(TaskOutput.parse(OUTPUT)).toEqual(OUTPUT);
    expect(TaskOutput.safeParse({ ...OUTPUT, createdAt: new Date() }).success).toBe(false);
    expect(TaskOutput.safeParse({ ...OUTPUT, createdAt: '06/11/2026' }).success).toBe(false);
    expect(TaskOutput.safeParse({ ...OUTPUT, revision: 0 }).success).toBe(false);
  });

  it('the compact response is id, ref and revision', () => {
    expect(CreateTaskResponse.parse({ id: ID, ref: 'TASK-3', revision: 1, title: 'outside' })).toEqual({ id: ID, ref: 'TASK-3', revision: 1 });
  });

  it('the search has a default and a maximum limit', () => {
    expect(SearchTasksInput.parse({ q: 'x' })).toEqual({ q: 'x', limit: 20 });
    expect(SearchTasksInput.safeParse({ q: 'x', limit: 51 }).success).toBe(false);
  });

  it('the search filters are optional and validated, and the period cannot be reversed', () => {
    const list = '3f2c8a52-7d4e-4c3b-9b1a-0d6a5e8f1c22';
    const filters = { listIds: [list], statusGroups: ['active', 'closed'], updatedFrom: '2026-11-01T03:00:00.000Z', updatedTo: '2026-11-02T02:59:59.999Z' };

    expect(SearchTasksInput.parse({ q: 'x', ...filters })).toMatchObject(filters);
    expect(SearchTasksInput.safeParse({ q: 'x', updatedFrom: filters.updatedFrom, updatedTo: filters.updatedFrom }).success).toBe(true);
    expect(SearchTasksInput.safeParse({ q: 'x', updatedTo: filters.updatedTo }).success).toBe(true);
    expect(SearchTasksInput.safeParse({ q: 'x', listIds: ['not an id'] }).success).toBe(false);
    expect(SearchTasksInput.safeParse({ q: 'x', statusGroups: ['done'] }).success).toBe(false);
    expect(SearchTasksInput.safeParse({ q: 'x', updatedFrom: '2026-11-01' }).success).toBe(false);
    expect(SearchTasksInput.safeParse({ q: 'x', listIds: Array.from({ length: SEARCH_LISTS_MAX + 1 }, () => list) }).success).toBe(false);
    const inverted = SearchTasksInput.safeParse({ q: 'x', updatedFrom: filters.updatedTo, updatedTo: filters.updatedFrom });
    expect(inverted.success).toBe(false);
    expect(inverted.error?.issues.map((issue) => issue.path)).toEqual([['updatedTo']]);
  });

  it('the job payload carries the version it was written in, and another version is refused', () => {
    const payload = { version: JOB_PAYLOAD_VERSION, workspaceId: ID, itemId: ID, revision: 2 };

    expect(ItemJobPayload.parse(payload)).toEqual(payload);
    expect(ItemJobPayload.safeParse({ ...payload, version: JOB_PAYLOAD_VERSION + 1 }).success).toBe(false);
    expect(ItemJobPayload.safeParse({ workspaceId: ID, itemId: ID, revision: 2 }).success).toBe(false);
  });
});

describe('update_task contract', () => {
  const issuesOf = (value: unknown) => {
    const result = UpdateTaskInput.safeParse(value);
    return result.success ? [] : result.error.issues.map((issue) => ({ path: issue.path, code: issue.code }));
  };

  it('accepts only the nine fields of the explicit list, and a field outside it is unrecognized_keys in changes', () => {
    expect(TASK_CHANGE_FIELDS).toEqual([
      'title',
      'descriptionMd',
      'statusId',
      'priority',
      'taskType',
      'startDate',
      'dueDate',
      'assigneeActorId',
      'estimateMinutes',
    ]);
    for (const field of ['listId', 'parentTaskId', 'archivedAt', 'position', 'revision', 'trace_id']) {
      expect(issuesOf({ taskId: ID, expectedRevision: 1, changes: { title: 'x', [field]: null } })).toEqual([
        { path: ['changes'], code: 'unrecognized_keys' },
      ]);
    }
  });

  it('null clears the optional fields, but title, status and type do not accept null', () => {
    const cleared = { descriptionMd: null, priority: null, startDate: null, dueDate: null, assigneeActorId: null, estimateMinutes: null };
    expect(UpdateTaskInput.parse({ taskId: ID, expectedRevision: 1, changes: cleared }).changes).toEqual(cleared);
    expect(issuesOf({ taskId: ID, expectedRevision: 1, changes: { title: null, statusId: null, taskType: null } })).toEqual([
      { path: ['changes', 'title'], code: 'invalid_type' },
      { path: ['changes', 'statusId'], code: 'invalid_type' },
      { path: ['changes', 'taskType'], code: 'invalid_value' },
    ]);
  });

  it('the expected revision is an integer from 1 up to the column limit, and the taskId is a UUID or a ref', () => {
    const changes = { priority: 'high' };
    expect(UpdateTaskInput.parse({ taskId: ID, expectedRevision: REVISION_MAX, changes }).expectedRevision).toBe(2_147_483_647);
    for (const expectedRevision of [0, 1.5, REVISION_MAX + 1, '1', undefined]) {
      expect(issuesOf({ taskId: ID, expectedRevision, changes }).map((issue) => issue.path)).toEqual([['expectedRevision']]);
    }
    expect(UpdateTaskInput.parse({ taskId: 'TASK-1', expectedRevision: 1, changes }).taskId).toBe('TASK-1');
    for (const taskId of ['TASK-0', 'TASK-01', 'task-1', 'DOC-1', 'nope']) {
      expect(issuesOf({ taskId, expectedRevision: 1, changes }).map((issue) => issue.path)).toEqual([['taskId']]);
    }
  });

  it('the update response is the compact create response with the ref of the next occurrence', () => {
    expectTypeOf<UpdateTaskResponse['spawnedRef']>().toEqualTypeOf<CreateTaskResponse['ref'] | null>();
    expect(UpdateTaskResponse.parse({ id: ID, ref: 'TASK-7', revision: 2, spawnedRef: null })).toEqual({ id: ID, ref: 'TASK-7', revision: 2, spawnedRef: null });
  });
});

describe('reorder_task contract', () => {
  const pathsOf = (value: unknown) => {
    const result = ReorderTaskInput.safeParse(value);
    return result.success ? [] : result.error.issues.map((issue) => issue.path);
  };
  const base = { taskId: ID, expectedRevision: 1, beforeTaskId: null, afterTaskId: null };

  it('the target status is optional; the two neighbors are required and accept null at the ends', () => {
    expect(ReorderTaskInput.parse(base)).toEqual(base);
    expect(ReorderTaskInput.parse({ ...base, statusId: ID, beforeTaskId: ID })).toEqual({ ...base, statusId: ID, beforeTaskId: ID });
    expect(pathsOf({ taskId: ID, expectedRevision: 1 })).toEqual([['beforeTaskId'], ['afterTaskId']]);
    expect(pathsOf({ ...base, statusId: null })).toEqual([['statusId']]);
  });

  it('ids that are not UUIDs and a revision out of range are refused at the field path', () => {
    expect(pathsOf({ ...base, taskId: 'TASK-1', beforeTaskId: 'x', afterTaskId: 1, statusId: '' })).toEqual([
      ['taskId'],
      ['statusId'],
      ['beforeTaskId'],
      ['afterTaskId'],
    ]);
    for (const expectedRevision of [0, REVISION_MAX + 1, '2']) {
      expect(pathsOf({ ...base, expectedRevision })).toEqual([['expectedRevision']]);
    }
  });

  it('the stored response carries id, ref, status and revision', () => {
    const response = { id: ID, ref: 'TASK-7', statusId: ID, revision: 2, spawnedRef: 'TASK-8' };
    expect(ReorderTaskResponse.parse(response)).toEqual(response);
    expect(ReorderTaskResponse.safeParse({ id: ID, ref: 'TASK-7', revision: 2 }).success).toBe(false);
  });
});

describe('API contracts: login and errors', () => {
  it('the login email is trimmed and lowercased, as the database stores it', () => {
    expect(EmailAddress.parse('  Dev@Physalis.LOCAL ')).toBe('dev@physalis.local');
    for (const invalid of ['', 'no-at-sign', 'a@b@c', 'with space@x.y', `${'a'.repeat(320)}@x.y`]) {
      expect(EmailAddress.safeParse(invalid).success).toBe(false);
    }
  });

  it('the login request uses the password field and refuses an empty or huge password', () => {
    expect(LoginInput.parse({ email: 'dev@physalis.local', password: 'x' })).toEqual({ email: 'dev@physalis.local', password: 'x' });
    expect(LoginInput.safeParse({ email: 'dev@physalis.local' }).success).toBe(false);
    expect(LoginInput.safeParse({ email: 'dev@physalis.local', password: '' }).success).toBe(false);
    expect(LoginInput.safeParse({ email: 'dev@physalis.local', password: 'x'.repeat(1025) }).success).toBe(false);
  });

  it('the login and /me response carries the user and the workspaces, and no hash or token', () => {
    const body = { user: { id: ID, email: 'dev@physalis.local', timezone: 'America/Sao_Paulo', locale: 'en' }, workspaces: [{ id: ID, name: 'Aurora Studio', role: 'owner', actor: { id: ID, name: 'Dev' } }] };

    expect(MeResponse.parse({ ...body, user: { ...body.user, passwordHash: 'scrypt$v1$x', token: 'x' } })).toEqual(body);
    expect(MeResponse.safeParse({ ...body, workspaces: [{ id: ID, name: 'x', role: 'admin', actor: null }] }).success).toBe(false);
  });

  it('[contracts:required-actor-on-me] each /me workspace carries the person actor (id and name) or null, and without the field the response is refused', () => {
    const user = { id: ID, email: 'dev@physalis.local', timezone: 'America/Sao_Paulo', locale: 'en' };
    const workspace = { id: ID, name: 'Aurora Studio', role: 'owner' };
    const actor = { id: ID, name: 'Dev' };

    const [withActor, withNull] = MeResponse.parse({ user, workspaces: [{ ...workspace, actor }, { ...workspace, actor: null }] }).workspaces;

    expect(withActor?.actor).toEqual(actor);
    expect(withNull?.actor).toBeNull();
    expect(MeResponse.safeParse({ user, workspaces: [workspace] }).success).toBe(false);
    expect(MeResponse.safeParse({ user, workspaces: [{ ...workspace, actor: undefined }] }).success).toBe(false);
    expect(MeResponse.parse({ user, workspaces: [{ ...workspace, actor: { ...actor, kind: 'user', email: 'x@y.z' } }] }).workspaces[0]?.actor).toEqual(actor);
    for (const invalid of [{ id: 'not-a-uuid', name: 'Dev' }, { id: ID }, 'Dev']) {
      expect(MeResponse.safeParse({ user, workspaces: [{ ...workspace, actor: invalid }] }).success).toBe(false);
    }
  });

  it('[contracts:last-changed-by] TaskOutput carries updatedByActorId, an actor or null, and refuses a value outside the format', () => {
    expect(TaskOutput.parse({ ...OUTPUT, updatedByActorId: null }).updatedByActorId).toBeNull();
    expect(TaskOutput.parse(OUTPUT).updatedByActorId).toBe(ID);
    expect(TaskOutput.safeParse({ ...OUTPUT, updatedByActorId: 'nobody' }).success).toBe(false);
  });

  it('the opened session has a 43-character base64url token and the expiry date', () => {
    const token = 'A'.repeat(43);

    expect(AuthSession.parse({ token, expiresAt: new Date(0) }).token).toBe(token);
    expect(SESSION_TOKEN_PATTERN.test(token)).toBe(true);
    expect(AuthSession.safeParse({ token: 'brief', expiresAt: new Date(0) }).success).toBe(false);
  });

  it('[contracts:health-ready] the database health only has the body `{ status: ok, database: ok }`, and the 503 uses the unavailable code', () => {
    expect(HealthReadyResponse.parse({ status: 'ok', database: 'ok' })).toEqual({ status: 'ok', database: 'ok' });
    for (const invalid of [{ status: 'ok' }, { status: 'ok', database: 'down' }, { database: 'ok' }]) {
      expect(HealthReadyResponse.safeParse(invalid).success).toBe(false);
    }
    expect(ERROR_CODES).toContain('unavailable');
    expect(ErrorResponse.safeParse({ error: { code: 'unavailable', message: 'x', traceId: 'a'.repeat(32) } }).success).toBe(true);
  });

  it('the single error format requires a known code, message and a 32-hex traceId; details is optional', () => {
    const traceId = 'a'.repeat(32);

    for (const code of ERROR_CODES) {
      expect(ErrorResponse.safeParse({ error: { code, message: 'x', traceId } }).success).toBe(true);
    }
    expect(ErrorResponse.parse({ error: { code: 'validation', message: 'x', traceId, details: { issues: [{ path: ['title'], code: 'too_big' }] } } }).error.details).toEqual({
      issues: [{ path: ['title'], code: 'too_big' }],
    });
    for (const invalid of [
      { error: { code: 'unknown', message: 'x', traceId } },
      { error: { code: 'internal', message: '', traceId } },
      { error: { code: 'internal', message: 'x', traceId: 'A'.repeat(32) } },
      { error: { code: 'internal', message: 'x' } },
      { code: 'internal', message: 'x', traceId },
    ]) {
      expect(ErrorResponse.safeParse(invalid).success).toBe(false);
    }
  });
});
