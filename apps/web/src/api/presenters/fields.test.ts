import { it, expect, describe } from 'vitest';

import { ApiError } from '../core/errors';
import { fieldRefusalOf } from './fields';

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

const validationError = (...codes: string[]) => new ApiError({ kind: 'validation', status: 422, traceId: TRACE, issues: codes.map((code) => ({ path: ['name'], code })) });

describe('[web-api:fields] client of the field definitions', () => {

  it('[web-api:fields] the 422s become the screen reasons: repeated name, native name and option that no longer exists; another 422, another error and the one that is not from the API do not', () => {
    expect(fieldRefusalOf(validationError('name_taken'))).toBe('name-taken');
    expect(fieldRefusalOf(validationError('native_field_name'))).toBe('native-name');
    expect(fieldRefusalOf(validationError('unknown_option'))).toBe('options-changed');
    expect(fieldRefusalOf(validationError('too_small', 'name_taken'))).toBe('name-taken');
    expect(fieldRefusalOf(validationError('too_small'))).toBeNull();
    expect(fieldRefusalOf(new ApiError({ kind: 'conflict', status: 409, traceId: TRACE, reason: 'idempotency' }))).toBeNull();
    expect(fieldRefusalOf(new Error('x'))).toBeNull();
  });
});
