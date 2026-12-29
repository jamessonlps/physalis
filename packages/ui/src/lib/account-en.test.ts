import { forceLocale } from '@physalis/i18n/testing';
import { describe, expect, it } from 'vitest';

forceLocale('en');
const authorize = await import('#lib/authorize-app');
const pullRequests = await import('#lib/pull-requests');
const timeZones = await import('#lib/time-zones');

const LOCAL = { name: 'Claude Code', redirectHost: '127.0.0.1', local: true };
const REMOTE = { name: 'Team panel', redirectHost: 'panel.example.com', local: false };
const ROW = { owner: 'octo', repo: 'app', number: 42 };

describe('[i18n:account-en] the texts of the account, the sign-in and the pull requests in English', () => {
  it('[i18n:account-en] the consent screen names the app and says where the answer goes', () => {
    expect(authorize.authorizeTitle(LOCAL)).toBe('Connect Claude Code to Physalis');
    expect(authorize.authorizeDestination(LOCAL)).toBe('An app on this computer (127.0.0.1)');
    expect(authorize.authorizeDestination(REMOTE)).toBe('The site panel.example.com');
    expect(authorize.AUTHORIZE_DESCRIPTION).toContain('Settings › Connections');
    expect(authorize.LOCAL_APP_NOTE).toContain('on this computer');
    expect(authorize.REMOTE_APP_NOTE).toContain('outside this computer');
    expect(authorize.AUTHORIZE_ERROR_TEXT['request-expired'].title).toBe('This authorization request expired');
    expect(authorize.AUTHORIZE_ERROR_TEXT['invalid-client'].title).toBe("Couldn't identify the app");
    expect(authorize.authorizeDoneText('approved').title).toBe('App authorized');
    expect(authorize.authorizeDoneText('denied')).toEqual({
      title: 'Authorization denied',
      description: 'Nothing was authorized. You can close this tab now.',
    });
  });

  it('[i18n:account-en] the connection name of the consent screen has no Portuguese left', () => {
    const texts = [authorize.AUTHORIZE_DESCRIPTION, authorize.LOCAL_APP_NOTE, authorize.REMOTE_APP_NOTE, authorize.authorizeTitle(REMOTE)];
    expect(texts.filter((text) => /[À-ú]/.test(text))).toEqual([]);
  });

  it('[i18n:account-en] the time zones have English names and keep the IANA values', () => {
    expect(timeZones.TIME_ZONES.map((zone) => zone.value)).toEqual([
      'America/Sao_Paulo',
      'America/Manaus',
      'America/Cuiaba',
      'America/Rio_Branco',
      'America/Noronha',
      'Europe/Lisbon',
    ]);
    expect(timeZones.TIME_ZONES.at(-1)).toEqual({ value: 'Europe/Lisbon', label: 'Lisbon' });
    expect(timeZones.TIME_ZONES[0]?.label).toBe('Brasília (São Paulo, Rio, Belo Horizonte)');
  });

  it('[i18n:account-en] the pull request labels, states and notices', () => {
    expect(pullRequests.PULL_REQUESTS_TITLE).toBe('Pull requests');
    expect(pullRequests.PULL_REQUESTS_EMPTY).toBe('No PR linked. Paste the link of a GitHub pull request.');
    expect(pullRequests.PULL_REQUEST_STATE_LABEL).toEqual({ draft: 'Draft', open: 'Open', merged: 'Merged', closed: 'Closed' });
    expect(pullRequests.unlinkPullRequestLabel(ROW)).toBe('Unlink octo/app#42');
    expect(pullRequests.pullRequestSyncNotice('no-token')).toEqual({
      text: 'No GitHub token in this workspace.',
      tone: 'warning',
      action: 'Add token',
    });
    expect(pullRequests.pullRequestSyncNotice('token-rejected')?.action).toBe('Replace token');
    expect(pullRequests.pullRequestSyncNotice('error')?.text).toBe("GitHub didn't respond. We'll try again shortly.");
  });

  it('[i18n:account-en] a chip says the state and that it opens GitHub in another tab', () => {
    const chip = { ...ROW, title: 'Fix login', state: 'draft' as const, sync: 'ok' as const };
    expect(pullRequests.pullRequestChipLabel(chip)).toBe('Fix login, draft (opens GitHub in another tab)');
    const alert = { ...chip, sync: 'no-access' as const };
    expect(pullRequests.pullRequestChipLabel(alert)).toBe(
      "Fix login, draft. The token doesn't reach this PR, or it doesn't exist. (opens GitHub in another tab)",
    );
  });

  it('[i18n:account-en] the "+N" counts, with 1 and 2 pull requests', () => {
    expect([1, 2].map(pullRequests.morePullRequestsLabel)).toEqual(['1 more pull request', '2 more pull requests']);
  });

  it('[i18n:account-en] the metadata line joins the author and the last read', () => {
    const meta = pullRequests.pullRequestMeta({ ...ROW, title: 'Fix login', authorLogin: 'ana', checkedAt: '2026-12-29T11:55:00.000Z' }, '2026-12-29T12:00:00.000Z');
    expect(meta).toBe('octo/app#42 · by ana · read 5 min ago');
  });

  it('[i18n:account-en] the token status, the buttons and the unreadable key', () => {
    expect(pullRequests.githubCredentialStatus({ state: 'missing', login: null, setAt: null, checkedAt: null })).toEqual({
      text: 'No token saved',
      hint: 'Without a token, the PRs linked to tasks do not show their state.',
    });
    expect(pullRequests.githubCredentialStatus({ state: 'unreadable', login: null, setAt: null, checkedAt: null }, true).hint).toBe(
      'The server has no secrets key and cannot open the saved token. See the notice above.',
    );
    expect(pullRequests.githubCredentialSetLabel({ state: 'missing', login: null, setAt: null, checkedAt: null })).toBe('Add token');
    expect(pullRequests.githubCredentialSetLabel({ state: 'ok', login: 'ana', setAt: null, checkedAt: null })).toBe('Replace token');
    expect(pullRequests.githubCredentialStatus({ state: 'ok', login: 'ana', setAt: null, checkedAt: null })).toEqual({
      text: 'Connected as ana',
      hint: null,
    });
  });
});
