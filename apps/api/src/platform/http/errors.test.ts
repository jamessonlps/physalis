import { AiCallError, AiModelNotInCatalogError, AiOutputError, AI_CALL_ERROR_CODES } from '@physalis/ai';
import { AI_FAILURES, CONFLICT_REASONS, DOMAIN_RESOURCES, ErrorResponse, conflict, forbidden, missingScope, notFound, validation, type DomainError } from '@physalis/contracts';
import { DomainFailure, PersistenceError } from '@physalis/core';
import { describe, expect, it } from 'vitest';
import { AiActionFailure, aiFailedMapping, aiFailureOf, errorBody, mapDomainError, mappingOf, UNAVAILABLE } from './errors.ts';
import { BEARER, TASK, WORKSPACE_ID, createTestApp, jsonInit } from '../../../test-kit/fake-core.ts';

const TASK_URL = `/workspaces/${WORKSPACE_ID}/tasks/TASK-1`;
const CREATE_URL = `/workspaces/${WORKSPACE_ID}/tasks`;

function createInit(): RequestInit {
  return jsonInit({ listId: TASK.listId, title: 'Any' }, { ...BEARER, 'Idempotency-Key': 'k-1' });
}

describe('[api:error-mapping] domain errors in HTTP', () => {
  const ISSUES = [
    { path: ['title'], code: 'too_big' },
    { path: ['startDate'], code: 'start_after_due' },
  ];
  const table: readonly (readonly [string, DomainError, number, string, object])[] = [
    ['not_found for a task', notFound('task'), 404, 'not_found', { resource: 'task' }],
    ['not_found for a list', notFound('list'), 404, 'not_found', { resource: 'list' }],
    ['not_found for a workspace', notFound('workspace'), 404, 'not_found', { resource: 'workspace' }],
    ['forbidden', forbidden(), 403, 'forbidden', {}],
    ['conflict on idempotency', conflict('idempotency'), 409, 'conflict', { reason: 'idempotency' }],
    ['conflict on revision', conflict('revision'), 409, 'conflict', { reason: 'revision' }],
    ['forbidden by a missing connection scope', missingScope('docs:write'), 403, 'forbidden', { scope: 'docs:write' }],
    ['conflict on order', conflict('order'), 409, 'conflict', { reason: 'order' }],
    ['validation with the paths', validation(ISSUES), 422, 'validation', { issues: ISSUES }],
  ];

  it.each(table)('[api:error-mapping] %s becomes the status and the single-format body', async (_name, error, status, code, details) => {
    const { app } = createTestApp({ core: { createTaskAndRead: () => Promise.reject(new DomainFailure(error)) } });

    const response = await app.request(CREATE_URL, createInit());

    expect(response.status).toBe(status);
    const body = ErrorResponse.parse(await response.json());
    expect(body.error.code).toBe(code);
    expect(body.error.traceId).toBe(response.headers.get('X-Trace-Id'));
    expect(body.error.message.length).toBeGreaterThan(0);
    expect(body.error.details ?? {}).toEqual(details);
  });

  it('[api:error-mapping] the database unavailable is 503 with the unavailable code, and only the single format returns it', () => {
    expect(UNAVAILABLE).toMatchObject({ status: 503, code: 'unavailable' });
    expect(errorBody(UNAVAILABLE, 'a'.repeat(32))).toEqual({ error: { code: 'unavailable', message: UNAVAILABLE.message, traceId: 'a'.repeat(32) } });
  });

  it('[api:error-mapping] every possible domain error has a status and a code (no kind is left without a mapping)', () => {
    const every: DomainError[] = [
      ...DOMAIN_RESOURCES.map((resource) => notFound(resource)),
      forbidden(),
      ...CONFLICT_REASONS.map((reason) => conflict(reason)),
      validation([{ path: ['x'], code: 'invalid_type' }]),
    ];

    const mapped = every.map((error) => [error.kind, mapDomainError(error).status]);

    expect(mapped).toEqual([
      ...DOMAIN_RESOURCES.map(() => ['not_found', 404]),
      ['forbidden', 403],
      ...CONFLICT_REASONS.map(() => ['conflict', 409]),
      ['validation', 422],
    ]);
  });

  it('[api:error-mapping] the message of each conflict says which one it was, without the request\'s content', () => {
    expect(mapDomainError(conflict('idempotency')).message).toBe('The idempotency key was already used with a different request.');
    expect(mapDomainError(conflict('revision')).message).toBe('The expected revision is not the current one.');
    expect(mapDomainError(conflict('order')).message).toBe('The requested neighbors are no longer in that order in the column.');
    expect(new Set(CONFLICT_REASONS.map((reason) => mapDomainError(conflict(reason)).message)).size).toBe(CONFLICT_REASONS.length);
  });

  it('[api:ai-app-routes] each AI failure becomes a 502 ai_failed with only the reason in details; the abort is left out and the message is fixed', () => {
    const causes = AI_CALL_ERROR_CODES.filter((code) => code !== 'aborted');
    for (const code of causes) {
      expect(mappingOf(new AiCallError(code))).toEqual(aiFailedMapping(code));
      expect(aiFailureOf(new AiCallError(code))).toBe(code);
    }
    expect(mappingOf(new AiOutputError())).toEqual(aiFailedMapping('invalid_output'));
    expect(mappingOf(new AiModelNotInCatalogError())).toEqual(aiFailedMapping('not_configured'));
    expect(mappingOf(new AiActionFailure('not_configured'))).toEqual(aiFailedMapping('not_configured'));
    expect(aiFailureOf(new AiCallError('aborted'))).toBeNull();
    expect(aiFailureOf(new Error('other'))).toBeNull();
    expect(mappingOf(new AiCallError('aborted')).status).toBe(500);
    const messages = new Set(AI_FAILURES.map((failure) => aiFailedMapping(failure).message));
    expect([...messages]).toEqual(['The AI could not answer. Nothing was changed.']);
    expect(aiFailedMapping('timeout')).toEqual({ status: 502, code: 'ai_failed', message: 'The AI could not answer. Nothing was changed.', details: { aiFailure: 'timeout' } });
  });

  it('[api:error-mapping] the idempotency conflict of create_task arrives as 409 on the creation route', async () => {
    const { app } = createTestApp({ core: { createTaskAndRead: () => Promise.reject(new DomainFailure(conflict('idempotency'))) } });

    const response = await app.request(CREATE_URL, createInit());

    expect(response.status).toBe(409);
    expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ reason: 'idempotency' });
  });

  it('[api:error-mapping] a non-domain error becomes a generic 500, without the error\'s message or stack', async () => {
    const secret = 'insert into items (title) values ($1) -- Title confidential';
    const { app, logs } = createTestApp({
      core: { getTask: () => Promise.reject(new PersistenceError('23505', 'items_ref_unique')) },
    });
    const boom = createTestApp({ core: { getTask: () => Promise.reject(new Error(secret)) } });

    const persistence = await app.request(TASK_URL, { headers: BEARER });
    const generic = await boom.app.request(TASK_URL, { headers: BEARER });

    for (const response of [persistence, generic]) {
      expect(response.status).toBe(500);
      const text = JSON.stringify(await response.json());
      expect(ErrorResponse.parse(JSON.parse(text)).error).toMatchObject({ code: 'internal', message: 'Unexpected error. Try again.' });
      expect(text).not.toContain('confidential');
      expect(text).not.toContain('items_ref_unique');
      expect(text).not.toMatch(/stack|\bat \w+/i);
    }
    expect(logs.parsed()).toContainEqual(expect.objectContaining({ error_type: 'PersistenceError', sqlstate: '23505', msg: 'unexpected error' }));
    expect(boom.logs.text()).not.toContain('confidential');
  });

  it('[api:error-mapping] a database failure without a SQLSTATE also becomes a 500, and the log carries only the error\'s type', async () => {
    const { app, logs } = createTestApp({ core: { getTask: () => Promise.reject(new PersistenceError(undefined, undefined)) } });

    const response = await app.request(TASK_URL, { headers: BEARER });

    expect(response.status).toBe(500);
    const entry = logs.parsed().find((line) => JSON.stringify(line).includes('unexpected error'));
    expect(entry).toMatchObject({ error_type: 'PersistenceError' });
    expect(JSON.stringify(entry)).not.toContain('sqlstate');
  });

  it('[api:error-mapping] even a thrown value that is not an Error becomes a 500, and the log carries only its type', async () => {
    const thrown: unknown = 'loose text with Title confidential';
    const { app, logs } = createTestApp({
      core: {
        getTask: () => {
          throw thrown;
        },
      },
    });

    const response = await app.request(TASK_URL, { headers: BEARER });

    expect(response.status).toBe(500);
    expect(ErrorResponse.parse(await response.json()).error).toMatchObject({ code: 'internal', message: 'Unexpected error. Try again.' });
    expect(response.headers.get('X-Trace-Id')).toMatch(/^[0-9a-f]{32}$/);
    expect(logs.parsed()).toContainEqual(expect.objectContaining({ msg: 'unexpected error', error_type: 'string' }));
    expect(logs.text()).not.toContain('confidential');
  });

  it('[api:error-mapping] the error body always has code, message and traceId, and details only when there are some', () => {
    const traceId = 'a'.repeat(32);

    expect(errorBody({ status: 404, code: 'not_found', message: 'x' }, traceId)).toEqual({
      error: { code: 'not_found', message: 'x', traceId },
    });
    expect(mappingOf(new Error('anything'))).toMatchObject({ status: 500, code: 'internal' });
    expect(mappingOf(new DomainFailure(forbidden()))).toMatchObject({ status: 403 });
  });
});
