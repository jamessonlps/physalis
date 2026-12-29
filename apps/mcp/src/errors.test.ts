import { CONFLICT_REASONS, CONNECTION_SCOPES, conflict, DOMAIN_RESOURCES, forbidden, missingScope, notFound, validation, type DomainError } from '@physalis/contracts';
import { DomainFailure, PersistenceError, StorageFailure } from '@physalis/core';
import { describe, expect, it } from 'vitest';
import { describeToolError, errorLogFields, httpFilesErrorOf, toolErrorOf } from './errors.ts';

const TRACE_ID = 'a'.repeat(32);

describe('[mcp:error-mapping] translation of domain errors', () => {
  it('[mcp:error-mapping] not_found points at the resource, with no request text', () => {
    for (const resource of DOMAIN_RESOURCES) {
      expect(describeToolError(notFound(resource))).toEqual({ code: 'not_found', message: 'Not found, or outside your reach: the places of your connection.', details: { resource } });
    }
  });

  it('[mcp:error-mapping] forbidden without a scope is the plain refusal, with no details', () => {
    const described = describeToolError(forbidden());
    expect(described.code).toBe('forbidden');
    expect(described.message).toBe('Not allowed to perform this operation.');
    expect(described.details).toBeUndefined();
  });

  it('[mcp:error-mapping] each conflict reason carries its own reason and its own message', () => {
    const messages = CONFLICT_REASONS.map((reason) => {
      const described = describeToolError(conflict(reason));
      expect(described.code).toBe('conflict');
      expect(described.details).toEqual({ reason });
      return described.message;
    });
    expect(new Set(messages).size).toBe(CONFLICT_REASONS.length);
  });

  it('[mcp:missing-scope] the forbidden of a missing permission carries the scope in details and names it in the message; without a scope, neither', () => {
    for (const scope of CONNECTION_SCOPES) {
      const described = describeToolError(missingScope(scope));
      expect(described).toMatchObject({ code: 'forbidden', details: { scope } });
      expect(described.message).toContain(scope);
      expect(described.message).toContain('"Tokens do MCP"');
    }
    expect(describeToolError(forbidden())).toEqual({ code: 'forbidden', message: 'Not allowed to perform this operation.' });
  });

  it('[mcp:missing-scope] the not_found says the places of the connection, for anything outside them', () => {
    expect(describeToolError(notFound('list'))).toEqual({ code: 'not_found', message: 'Not found, or outside your reach: the places of your connection.', details: { resource: 'list' } });
  });

  it('[mcp:error-mapping] the order conflict says the neighbors changed and how to repeat', () => {
    expect(describeToolError(conflict('order'))).toEqual({
      code: 'conflict',
      message: 'The requested neighbors are no longer in that order in the column. Read the list again and repeat with the current neighbors.',
      details: { reason: 'order' },
    });
  });

  it('[mcp:error-mapping] validation carries the paths and the codes of the fields', () => {
    const described = describeToolError(validation([{ path: ['changes', 'title'], code: 'too_big' }]));
    expect(described).toEqual({
      code: 'validation',
      message: 'The request has invalid fields.',
      details: { issues: [{ path: ['changes', 'title'], code: 'too_big' }] },
    });
  });

  it('[mcp:error-mapping] a thrown domain error becomes the body with the trace_id; any other becomes internal without the message', () => {
    const domain: DomainError = conflict('revision');
    expect(toolErrorOf(new DomainFailure(domain), TRACE_ID)).toEqual({
      body: { ...describeToolError(domain), traceId: TRACE_ID },
      unexpected: false,
    });
    const unexpected = toolErrorOf(new Error('failure with the password database-secret'), TRACE_ID);
    expect(unexpected).toEqual({ body: { code: 'internal', message: 'Unexpected error. Try again.', traceId: TRACE_ID }, unexpected: true });
    expect(JSON.stringify(unexpected)).not.toContain('database-secret');
    expect(toolErrorOf(new StorageFailure('too_large'), TRACE_ID)).toEqual({
      body: { code: 'payload_too_large', message: 'The file is over 25 MB.', traceId: TRACE_ID },
      unexpected: false,
    });
    expect(toolErrorOf(new StorageFailure('length_mismatch'), TRACE_ID)).toEqual({
      body: { code: 'validation', message: 'The request body size does not match Content-Length.', traceId: TRACE_ID },
      unexpected: false,
    });
    expect(toolErrorOf(new StorageFailure('unavailable'), TRACE_ID)).toEqual({
      body: { code: 'storage_unavailable', message: 'File storage is unavailable.', traceId: TRACE_ID },
      unexpected: false,
    });
  });

  it('[mcp:error-mapping] httpFilesErrorOf maps DomainFailure, StorageFailure and unexpected errors to HTTP status', () => {
    expect(httpFilesErrorOf(new DomainFailure(notFound('task')), TRACE_ID).status).toBe(404);
    expect(httpFilesErrorOf(new DomainFailure(forbidden()), TRACE_ID).status).toBe(403);
    expect(httpFilesErrorOf(new DomainFailure(conflict('idempotency')), TRACE_ID).status).toBe(409);
    expect(httpFilesErrorOf(new DomainFailure(validation([{ path: ['name'], code: 'owner_archived' }])), TRACE_ID)).toMatchObject({
      status: 422,
      body: { error: { code: 'validation', message: 'This task or doc is archived and cannot be changed.', traceId: TRACE_ID } },
      unexpected: false,
    });
    expect(httpFilesErrorOf(new StorageFailure('too_large'), TRACE_ID).status).toBe(413);
    expect(httpFilesErrorOf(new StorageFailure('length_mismatch'), TRACE_ID).status).toBe(400);
    expect(httpFilesErrorOf(new StorageFailure('unavailable'), TRACE_ID).status).toBe(503);
    expect(httpFilesErrorOf(new Error('boom'), TRACE_ID)).toEqual({
      status: 500,
      body: { error: { code: 'internal', message: 'Unexpected error. Try again.', traceId: TRACE_ID } },
      unexpected: true,
    });
  });
});

describe('log fields of an unexpected error', () => {
  it('carries only the type and, if it came from the database, the SQLSTATE; never the message', () => {
    expect(errorLogFields(new TypeError('with secret content'))).toEqual({ error_type: 'TypeError' });
    expect(errorLogFields('text thrown')).toEqual({ error_type: 'string' });
    const fromDatabase = new PersistenceError('23505', 'uq_tasks');
    expect(errorLogFields(fromDatabase)).toEqual({ error_type: 'PersistenceError', sqlstate: '23505' });
    expect(errorLogFields(new PersistenceError(undefined, undefined))).toEqual({ error_type: 'PersistenceError' });
  });
});
