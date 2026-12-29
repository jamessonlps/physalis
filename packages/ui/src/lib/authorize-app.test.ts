import { describe, expect, it } from 'vitest';

import {
  AUTHORIZE_DESCRIPTION,
  AUTHORIZE_ERROR_TEXT,
  authorizeAccessDefault,
  authorizeDefaultName,
  authorizeDestination,
  authorizeDoneText,
  authorizeTitle,
  LOCAL_APP_NOTE,
  REMOTE_APP_NOTE,
} from '#lib/authorize-app';
import { CONNECTION_SCOPES } from '#lib/model/agents';

const LOCAL = { name: 'Claude Code', redirectHost: '127.0.0.1', local: true };
const REMOTE = { name: 'Team dashboard', redirectHost: 'dashboard.example.com', local: false };

describe('[ui:authorize-app-texts] the words of the consent screen', () => {
  it('[ui:authorize-app-texts] the title names the app, and the destination says whether it is this computer', () => {
    expect(authorizeTitle(LOCAL)).toBe('Connect Claude Code to Physalis');
    expect(authorizeDestination(LOCAL)).toBe('An app on this computer (127.0.0.1)');
    expect(authorizeDestination(REMOTE)).toBe('The site dashboard.example.com');
    expect(AUTHORIZE_DESCRIPTION).toContain('Settings › Connections');
    expect(LOCAL_APP_NOTE).toContain('on this computer');
    expect(REMOTE_APP_NOTE).toContain('outside this computer');
  });

  it('[ui:authorize-app-texts] the permissions start from what the app asked for, and from read only when it asked for nothing', () => {
    expect(authorizeAccessDefault([])).toEqual({ access: 'read-only', custom: ['tasks:write'] });
    expect(authorizeAccessDefault([...CONNECTION_SCOPES])).toEqual({ access: 'read-write', custom: [...CONNECTION_SCOPES] });
    expect(authorizeAccessDefault(['docs:write', 'tasks:write'])).toEqual({ access: 'custom', custom: ['tasks:write', 'docs:write'] });
  });

  it('[ui:authorize-app-texts] the connection starts with the name of the app, cut to the size of the field', () => {
    expect(authorizeDefaultName(LOCAL)).toBe('Claude Code');
    expect(authorizeDefaultName({ ...LOCAL, name: 'x'.repeat(80) })).toHaveLength(60);
  });

  it('[ui:authorize-app-texts] each error has a title and what to do, and the decision has its closing words', () => {
    expect(AUTHORIZE_ERROR_TEXT['request-expired'].title).toBe('This authorization request expired');
    expect(AUTHORIZE_ERROR_TEXT['invalid-client'].description).toContain('Go back to the app');
    expect(AUTHORIZE_ERROR_TEXT['invalid-request'].description).toContain('nothing was authorized');
    expect(authorizeDoneText('approved').title).toBe('App authorized');
    expect(authorizeDoneText('denied')).toEqual({ title: 'Authorization denied', description: 'Nothing was authorized. You can close this tab now.' });
  });
});
