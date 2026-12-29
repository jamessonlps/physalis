import {
  conflict,
  DomainError,
  forbidden,
  notFound,
  validation,
  type DomainErrorKind,
} from '@physalis/contracts';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { describeDomainError, DomainFailure, issuesFromZod, parseOrFail, STORAGE_FAILURE_KINDS, StorageFailure } from './errors.ts';

function httpStatusOf(error: DomainError): number {
  switch (error.kind) {
    case 'not_found':
      return 404;
    case 'forbidden':
      return 403;
    case 'conflict':
      return 409;
    case 'validation':
      return 422;
  }
}

describe('[core:domain-errors] domain errors', () => {
  it('[core:domain-errors] each constructor produces the contract data, accepted by the schema', () => {
    const errors = [
      notFound('list'),
      forbidden(),
      conflict('idempotency'),
      conflict('revision'),
      validation([{ path: ['title'], code: 'too_big' }]),
    ];

    expect(errors).toEqual([
      { kind: 'not_found', resource: 'list' },
      { kind: 'forbidden' },
      { kind: 'conflict', reason: 'idempotency' },
      { kind: 'conflict', reason: 'revision' },
      { kind: 'validation', issues: [{ path: ['title'], code: 'too_big' }] },
    ]);
    for (const error of errors) expect(DomainError.parse(error)).toEqual(error);
  });

  it('[core:domain-errors] the union is discriminated by kind and the switch over it is exhaustive', () => {
    expectTypeOf<DomainErrorKind>().toEqualTypeOf<'not_found' | 'forbidden' | 'conflict' | 'validation'>();
    expect([notFound('task'), forbidden(), conflict('revision'), validation([{ path: ['q'], code: 'too_small' }])].map(httpStatusOf)).toEqual([
      404, 403, 409, 422,
    ]);
  });

  it('[core:domain-errors] the schema rejects an unknown kind, a resource outside the list and validation with no problems', () => {
    expect(DomainError.safeParse({ kind: 'teapot' }).success).toBe(false);
    expect(DomainError.safeParse({ kind: 'not_found', resource: 'planeta' }).success).toBe(false);
    expect(DomainError.safeParse({ kind: 'conflict', reason: 'other' }).success).toBe(false);
    expect(DomainError.safeParse({ kind: 'validation', issues: [] }).success).toBe(false);
  });

  it('[core:domain-errors] the description says the type, the resource, the reason and the fields, never the values', () => {
    expect(describeDomainError(notFound('status'))).toBe('not found: status');
    expect(describeDomainError(forbidden())).toBe('no access to the workspace');
    expect(describeDomainError(conflict('idempotency'))).toBe('conflict: idempotency');
    expect(
      describeDomainError(
        validation([
          { path: ['context', 'workspaceId'], code: 'invalid_format' },
          { path: ['title'], code: 'too_big' },
        ]),
      ),
    ).toBe('invalid request: context.workspaceId, title');
  });

  it('[core:domain-errors] DomainFailure is an Error with the contract data and the description as message', () => {
    const failure = new DomainFailure(conflict('idempotency'));

    expect(failure).toBeInstanceOf(Error);
    expect(failure.name).toBe('DomainFailure');
    expect(failure.error).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect(failure.message).toBe('conflict: idempotency');
  });

  it('[core:domain-errors] Zod problems become path and code, without the message or the received value', () => {
    const secret = 'content-confidential-123';
    const result = z.object({ title: z.string().max(3), size: z.int() }).safeParse({ title: secret, size: 'x' });
    if (result.success) throw new Error('should fail');

    const issues = issuesFromZod(result.error.issues, ['input']);

    expect(issues).toEqual([
      { path: ['input', 'title'], code: 'too_big' },
      { path: ['input', 'size'], code: 'invalid_type' },
    ]);
    expect(JSON.stringify(issues)).not.toContain(secret);
    expect(issuesFromZod(result.error.issues)[0]?.path).toEqual(['title']);
  });

  it('[core:domain-errors] parseOrFail returns the validated data or throws validation with the paths under the prefix', () => {
    const schema = z.object({ limit: z.int().default(20) });

    expect(parseOrFail(schema, {})).toEqual({ limit: 20 });
    let failure: unknown;
    try {
      parseOrFail(schema, { limit: 'many' }, ['search']);
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(DomainFailure);
    expect(failure).toMatchObject({
      error: { kind: 'validation', issues: [{ path: ['search', 'limit'], code: 'invalid_type' }] },
    });
  });
});

describe('StorageFailure', () => {
  it('[core:attachment-storage-down] carries only the type, in a fixed message with nothing from S3', () => {
    for (const kind of STORAGE_FAILURE_KINDS) {
      const failure = new StorageFailure(kind);
      expect(failure).toBeInstanceOf(Error);
      expect(failure.name).toBe('StorageFailure');
      expect(failure.kind).toBe(kind);
      expect(failure.message).toBe(`file storage: ${kind}`);
    }
    expect(STORAGE_FAILURE_KINDS).toEqual(['unavailable', 'too_large', 'length_mismatch']);
  });
});
