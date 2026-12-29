import { it, expect, describe } from 'vitest';

import { ApiError } from '../core/errors';
import { connectionRefusalOf, connectionRefusalText } from './connections';

const error = (init: ConstructorParameters<typeof ApiError>[0]) => new ApiError(init);

describe('[web:connections] why creating or editing a connection was refused', () => {
  it('[web:connections] a chosen place that no longer exists (404 of a space, folder or list) and the refused values (422) are the dialog sentences', () => {
    for (const resource of ['space', 'folder', 'list'] as const) {
      expect(connectionRefusalOf(error({ kind: 'not-found', status: 404, traceId: null, resource }))).toBe('place-missing');
    }
    expect(connectionRefusalOf(error({ kind: 'validation', status: 422, traceId: null, issues: [{ path: ['places'], code: 'too_big' }] }))).toBe('invalid');
    expect(connectionRefusalText('place-missing')).toBe('One of the chosen places no longer exists. Choose again.');
    expect(connectionRefusalText('invalid')).toBe('The API rejected the data: the name can have up to 200 characters and there can be 1 to 20 places. Nothing was saved.');
  });

  it('[web:connections] other failures (the connection that no longer exists, a conflict, the network, an error that is not from the API) stay with the container', () => {
    expect(connectionRefusalOf(error({ kind: 'not-found', status: 404, traceId: null, resource: 'connection' }))).toBeNull();
    expect(connectionRefusalOf(error({ kind: 'conflict', status: 409, traceId: null, reason: 'idempotency' }))).toBeNull();
    expect(connectionRefusalOf(error({ kind: 'unavailable', status: null, traceId: null }))).toBeNull();
    expect(connectionRefusalOf(new Error('x'))).toBeNull();
  });
});
