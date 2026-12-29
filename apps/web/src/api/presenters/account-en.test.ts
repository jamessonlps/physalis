import { GITHUB_TOKEN_MAX } from '@physalis/contracts';
import { forceLocale } from '@physalis/i18n/testing';
import { describe, expect, it } from 'vitest';

import type { ApiErrorInit } from '../core/errors';

forceLocale('en');
const { m } = await import('@physalis/i18n');
const { ApiError } = await import('../core/errors');
const account = await import('./account');
const { googleErrorPhrase } = await import('./google');
const github = await import('./github');
const oauth = await import('./oauth');

const failure = (kind: ApiErrorInit['kind'], extra: Partial<ApiErrorInit> = {}) => new ApiError({ kind, status: null, traceId: null, ...extra });
const issue = (path: string, code: string) => ({ path: [path], code });

describe('[i18n:account-en] the presenters of the account, sign-in and pull requests in English', () => {
  it('[i18n:account-en] the retry sentences, with no time, 1 and 5 minutes', () => {
    expect(account.retryPhrase(null)).toBe('Try again shortly.');
    expect(account.retryPhrase(1)).toBe('Try again in 1 minute.');
    expect(account.retryPhrase(5)).toBe('Try again in 5 minutes.');
  });

  it('[i18n:account-en] the rate limits are one sentence each, for the password and for the first access', () => {
    expect(account.tooManyPasswordText(2)).toBe('Too many attempts with the current password. Try again in 2 minutes.');
    expect(account.tooManyPasswordText(null)).toBe('Too many attempts with the current password. Try again shortly.');
    expect(account.tooManyFirstAccessText(1)).toBe('Too many first-time setup attempts. Try again in 1 minute.');
    expect(account.tooManyFirstAccessText(null)).toBe('Too many first-time setup attempts. Try again shortly.');
  });

  it('[i18n:account-en] the profile refusals, in English', () => {
    expect(account.profileFailureOf(new Error('network'))).toEqual({
      field: null,
      message: "Your profile wasn't saved: the server didn't respond. Try again.",
    });
    expect(account.passwordChangeFailureOf('nothing')).toBe('unavailable');
  });

  it('[i18n:account-en] the Google sign-in codes, each one sentence', () => {
    expect(googleErrorPhrase('cancelled')).toBe('You cancelled sign-in with Google.');
    expect(googleErrorPhrase('first_access_open')).toBe('There is no account yet. Create the first one in First-time setup.');
    expect(googleErrorPhrase('provider_unavailable')).toBe("Google didn't respond. Try again in a moment.");
  });

  it('[i18n:account-en] the pull request refusals, with the limit in digits', () => {
    expect(github.pullRequestLinkRefusalText('already-linked')).toBe('This PR is already linked to this task.');
    expect(github.pullRequestLinkRefusalText('limit')).toMatch(/^This task already has \d+ linked PRs\. Unlink one to link another\.$/);
    expect(github.pullRequestUnlinkedToast('octo/app#42')).toEqual({ title: 'PR unlinked', description: 'octo/app#42' });
    expect(github.PULL_REQUEST_UNLINK_FAILED_TITLE).toBe("The PR wasn't unlinked");
    expect(github.githubCredentialFailureText('failed', 'save')).toBe("The token wasn't saved. Nothing was changed. Try again.");
    expect(github.githubCredentialFailureText('failed', 'remove')).toBe("The token wasn't removed. Nothing was changed. Try again.");
  });

  it('[i18n:account-en] the consent decision failures', () => {
    expect(oauth.oauthDecisionFailureText('invalid')).toBe('Physalis refused the choice. Check the name and places and try again.');
    expect(oauth.oauthDecisionFailureText('failed')).toBe("The authorization wasn't completed and nothing changed. Try again.");
  });

  it('[i18n:account-en] the profile refusals, each one with its field', () => {
    expect(account.profileFailureOf(failure('rate-limited', { retryAfterSeconds: 120 }))).toEqual({
      field: 'currentPassword',
      message: 'Too many attempts with the current password. Try again in 2 minutes.',
    });
    const validation = (...issues: ReturnType<typeof issue>[]) => failure('validation', { issues });
    expect(account.profileFailureOf(validation(issue('currentPassword', 'invalid_current_password')))).toEqual({
      field: 'currentPassword',
      message: m.account.wrongCurrentPassword,
    });
    expect(account.profileFailureOf(validation(issue('currentPassword', 'required')))).toEqual({
      field: 'currentPassword',
      message: m.account.passwordNeededForEmail,
    });
    expect(account.profileFailureOf(validation(issue('email', 'email_taken')))).toEqual({ field: 'email', message: m.account.emailTaken });
    expect(account.profileFailureOf(validation(issue('email', 'invalid_email')))).toEqual({ field: 'email', message: m.account.emailFormat });
    expect(account.profileFailureOf(validation(issue('name', 'too_long')))).toEqual({ field: null, message: m.account.profileNotSavedCheck });
    expect(account.profileFailureOf(failure('unavailable'))).toEqual({ field: null, message: m.account.profileNotSavedCheck });
  });

  it('[i18n:account-en] the first-time setup refusals: each field, the email taken, the limit and the form', () => {
    expect(account.firstAccessFailureOf(failure('not-found'))).toEqual({ kind: 'already-done' });
    expect(account.firstAccessFailureOf(failure('rate-limited', { retryAfterSeconds: 60 }))).toEqual({
      kind: 'too-many-attempts',
      retryAfterMinutes: 1,
    });
    expect(account.firstAccessFailureOf(failure('conflict'))).toEqual({ kind: 'unavailable' });
    const validation = (...issues: ReturnType<typeof issue>[]) => failure('validation', { issues });
    expect(account.firstAccessFailureOf(validation(issue('email', 'email_taken')))).toEqual({
      kind: 'field',
      field: 'email',
      message: m.account.emailTaken,
    });
    expect(account.firstAccessFailureOf(validation(issue('email', 'invalid_email')))).toEqual({
      kind: 'field',
      field: 'email',
      message: m.account.emailFormat,
    });
    expect(account.firstAccessFailureOf(validation(issue('name', 'too_long')))).toEqual({
      kind: 'field',
      field: 'name',
      message: m.account.nameLength,
    });
    expect(account.firstAccessFailureOf(validation(issue('password', 'too_short')))).toEqual({
      kind: 'field',
      field: 'password',
      message: m.account.passwordLength,
    });
    expect(account.firstAccessFailureOf(validation(issue('workspaceName', 'too_long')))).toEqual({
      kind: 'field',
      field: 'workspace',
      message: m.account.workspaceNameLength,
    });
    expect(account.firstAccessFailureOf(validation(issue('timeZone', 'invalid')))).toEqual({
      kind: 'form',
      message: m.account.timeZoneRefused,
    });
  });

  it('[i18n:account-en] every Google sign-in code has its own sentence', () => {
    expect(googleErrorPhrase('invalid_state')).toBe(m.auth.googleInvalid);
    expect(googleErrorPhrase('invalid_token')).toBe(m.auth.googleInvalid);
    expect(googleErrorPhrase('email_not_verified')).toBe(m.auth.googleNotVerified);
    expect(googleErrorPhrase('no_linked_account')).toBe(m.auth.googleNoAccount);
  });

  it('[i18n:account-en] every pull request link and unlink refusal, and the token refusals', () => {
    expect(github.pullRequestLinkRefusalText('invalid')).toBe(m.github.invalidLink);
    expect(github.pullRequestLinkRefusalText('task-archived')).toBe(m.github.taskArchivedLink);
    expect(github.pullRequestLinkRefusalText('missing')).toBe(m.github.taskMissing);
    expect(github.pullRequestLinkRefusalText('failed')).toBe(m.github.linkFailed);
    expect(github.pullRequestUnlinkRefusalText('task-archived')).toBe(m.github.taskArchivedUnlink);
    expect(github.pullRequestUnlinkRefusalText('missing')).toBe(m.github.taskMissing);
    expect(github.pullRequestUnlinkRefusalText('failed')).toBe(m.github.unlinkFailed);
    expect(github.githubCredentialFailureText('secrets-unavailable', 'save')).toBe(m.github.secretsUnavailable);
    expect(github.githubCredentialFailureText('invalid', 'save')).toBe(m.github.tokenInvalid({ max: GITHUB_TOKEN_MAX }));
    expect(github.githubCredentialFailureText('failed', 'remove')).toBe(m.github.tokenNotRemoved);
  });
});
