import { describe, expect, it } from 'vitest';

import {
  accessOf,
  CONNECTION_KIND_LABEL,
  CONNECTION_VALIDITY,
  CONNECTION_VALIDITY_DEFAULT,
  connectionState,
  createdConnectionNote,
  isReadWrite,
  permissionsSummary,
  placesSummary,
  validityText,
} from '#lib/connection-summary';
import { formatInstantDate } from '#lib/format';
import { CONNECTION_SCOPE_LABEL, CONNECTION_SCOPES, type SessionTargetPath } from '#lib/model/agents';

function space(id: string, name: string): SessionTargetPath {
  return { target: { kind: 'space', id }, path: [{ kind: 'space', id, name }] };
}

describe('[ui:connection-permissions-summary] the permissions and the places of a connection in one line', () => {
  it('[ui:connection-permissions-summary] no permission is read only, all five is read and write', () => {
    expect(permissionsSummary([])).toBe('Read-only');
    expect(permissionsSummary([...CONNECTION_SCOPES])).toBe('Read and write');
    expect(permissionsSummary(['structure:write', 'docs:archive', 'docs:write', 'attachments:write', 'tasks:write'])).toBe('Read and write');
    expect(accessOf([])).toBe('read-only');
    expect(accessOf([...CONNECTION_SCOPES])).toBe('read-write');
    expect(isReadWrite(['tasks:write'])).toBe(false);
  });

  it('[ui:connection-permissions-summary] the rest is the labels in a list, in a fixed order', () => {
    expect(permissionsSummary(['attachments:write', 'tasks:write'])).toBe('Create and edit tasks and Attach files');
    expect(permissionsSummary(['structure:write'])).toBe('Create and organize structure');
    expect(permissionsSummary(['docs:archive', 'tasks:write', 'docs:write'])).toBe('Create and edit tasks, Create and edit docs, and Archive and delete docs');
    expect(accessOf(['docs:write'])).toBe('custom');
    expect(CONNECTION_SCOPE_LABEL).toEqual({
      'tasks:write': 'Create and edit tasks',
      'attachments:write': 'Attach files',
      'docs:write': 'Create and edit docs',
      'docs:archive': 'Archive and delete docs',
      'structure:write': 'Create and organize structure',
    });
  });

  it('[ui:connection-permissions-summary] the places: the whole workspace, up to two names, then "and N more"', () => {
    expect(placesSummary([{ target: { kind: 'workspace' }, path: [] }])).toBe('Whole workspace');
    expect(placesSummary([space('s1', 'Personal')])).toBe('Personal');
    expect(placesSummary([space('s1', 'Personal'), space('s2', 'Juniper')])).toBe('Personal and Juniper');
    expect(placesSummary([space('s1', 'Personal'), space('s2', 'Juniper'), space('s3', 'Studies'), space('s4', 'Home')])).toBe('Personal, Juniper and 2 more');
    const list: SessionTargetPath = {
      target: { kind: 'list', id: 'l1' },
      path: [
        { kind: 'space', id: 's1', name: 'Personal' },
        { kind: 'list', id: 'l1', name: 'Tasks' },
      ],
    };
    expect(placesSummary([list])).toBe('Tasks');
    expect(placesSummary([{ target: { kind: 'space', id: 's9' }, path: [] }])).toBe('Place that no longer exists');
  });

  it('[ui:connection-permissions-summary] the validity choices start at 90 days and include no validity', () => {
    expect(CONNECTION_VALIDITY.map((option) => option.label)).toEqual(['30 days', '90 days', '1 year', 'No expiration']);
    expect(CONNECTION_VALIDITY_DEFAULT).toBe(90);
  });
});

describe('[ui:connection-state] whether a connection works and its validity in a phrase', () => {
  const now = new Date(2026, 11, 18, 12, 0).toISOString();
  const before = new Date(2026, 11, 10, 9, 0).toISOString();
  const after = new Date(2027, 0, 10, 9, 0).toISOString();

  it('[ui:connection-state] revoked wins over expired, and without validity it never expires', () => {
    expect(connectionState({ expiresAt: null, revokedAt: null }, now)).toBe('active');
    expect(connectionState({ expiresAt: after, revokedAt: null }, now)).toBe('active');
    expect(connectionState({ expiresAt: before, revokedAt: null }, now)).toBe('expired');
    expect(connectionState({ expiresAt: before, revokedAt: before }, now)).toBe('revoked');
    expect(connectionState({ expiresAt: null, revokedAt: before }, now)).toBe('revoked');
  });

  it('[ui:connection-state] the phrase says without validity, when it ends, when it ended or when it was revoked', () => {
    expect(validityText({ expiresAt: null, revokedAt: null }, now)).toBe('No expiration');
    expect(validityText({ expiresAt: after, revokedAt: null }, now)).toBe('Expires on Jan 10, 2027');
    expect(validityText({ expiresAt: before, revokedAt: null }, now)).toBe('Expired on Dec 10, 2026');
    expect(validityText({ expiresAt: after, revokedAt: before }, now)).toBe(`Revoked on ${formatInstantDate(before)}`);
    expect(formatInstantDate(before)).toBe('Dec 10, 2026');
  });

  it('[ui:connection-state] the kind of a connection is a personal token', () => {
    expect(CONNECTION_KIND_LABEL.token).toBe('Personal token');
    expect(CONNECTION_KIND_LABEL.oauth).toBe('Authorized app');
  });
});

describe('[ui:connection-created-note] the sentence of the created token follows the permissions of the connection', () => {
  it('[ui:connection-created-note] a read only connection says the agent only reads, and does not promise writes', () => {
    const note = createdConnectionNote([]);
    expect(note).toBe("The agent only reads, and only in the connection's places.");
    expect(note).not.toContain('writes');
  });

  it('[ui:connection-created-note] any write permission says the agent reads and writes, and where its writes show up', () => {
    for (const scopes of [['tasks:write'], [...CONNECTION_SCOPES]] as const) {
      expect(createdConnectionNote(scopes)).toBe(
        "The agent reads and writes only in the connection's places and with its permissions. What it writes shows up in the connection's activity.",
      );
    }
  });
});
