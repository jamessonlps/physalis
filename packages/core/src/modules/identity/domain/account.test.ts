import { validation } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { CREATE_ACCOUNT_OPERATION, EMAIL_TAKEN, parseCreateAccountInput } from './account.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';

const VALID = { email: 'person@example.test', displayName: 'Real Person', workspaceName: 'Home', password: 'a-real-long-password' };

function issuesOf(input: unknown) {
  try {
    parseCreateAccountInput(input);
  } catch (error) {
    if (error instanceof DomainFailure && error.error.kind === 'validation') return error.error.issues;
    throw error;
  }
  throw new Error('should refuse the request');
}

describe('new account request', () => {
  it('[core:create-account] normalizes the email like the login and trims the edge spaces of the names, without touching the password', () => {
    expect(parseCreateAccountInput({ ...VALID, email: '  Person@Example.TEST ', displayName: ' Ana ', workspaceName: '  Home of Ana  ', password: '  password with spaces on the edges  ' })).toEqual({
      email: 'person@example.test',
      displayName: 'Ana',
      workspaceName: 'Home of Ana',
      password: '  password with spaces on the edges  ',
    });
  });

  it.each([
    ['an 11-character password', { password: 'a'.repeat(11) }, 'password'],
    ['a 1025-character password', { password: 'a'.repeat(1025) }, 'password'],
    ['an email without an at sign', { email: 'no-at-sign' }, 'email'],
    ['a name with only spaces', { displayName: '   ' }, 'displayName'],
    ['a 201-character workspace', { workspaceName: 'a'.repeat(201) }, 'workspaceName'],
  ])('[core:create-account] %s is validation on the field, only with the path and the code, never the value', (_name, override, field) => {
    const issues = issuesOf({ ...VALID, ...override });

    expect(issues.map((issue) => issue.path)).toEqual([[field]]);
    expect(JSON.stringify(issues)).not.toContain('no-at-sign');
  });

  it('[core:create-account] accepts the password of 12 and of 1024 characters, and the names of 200', () => {
    expect(parseCreateAccountInput({ ...VALID, password: 'a'.repeat(12) }).password).toHaveLength(12);
    expect(parseCreateAccountInput({ ...VALID, password: 'a'.repeat(1024), displayName: 'a'.repeat(200), workspaceName: 'b'.repeat(200) }).password).toHaveLength(1024);
  });

  it('[core:create-account-duplicate-email] the repeated email error is validation on the email field with the email_taken code, and the activity operation has a fixed name', () => {
    expect(EMAIL_TAKEN).toEqual(validation([{ path: ['email'], code: 'email_taken' }]));
    expect(CREATE_ACCOUNT_OPERATION).toBe('create_account');
  });
});
