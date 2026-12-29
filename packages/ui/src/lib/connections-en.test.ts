import { forceLocale } from '@physalis/i18n/testing';
import { describe, expect, it } from 'vitest';

forceLocale('en');
const summary = await import('#lib/connection-summary');
const { connectionClientSnippets } = await import('#lib/connection-client-snippets');
const { actionText, writesSummary } = await import('#lib/agent-session-texts');
const { periodInterval, periodWritesText } = await import('#lib/work-period-texts');
const { CONNECTION_SCOPE_HELP, CONNECTION_SCOPE_LABEL } = await import('#lib/model/agents');

const space = (id: string, name: string) => ({ target: { kind: 'space' as const, id }, path: [{ kind: 'space' as const, id, name }] });
const NONE = { created: 0, updated: 0, commented: 0, renamed: 0, archived: 0, trashed: 0, restored: 0, moved: 0 };

describe('[i18n:connections-en] the texts of a connection in English', () => {
  it('[i18n:connections-en] permissions, places, kinds and validity', () => {
    expect(summary.permissionsSummary([])).toBe('Read-only');
    expect(summary.permissionsSummary(['tasks:write', 'attachments:write'])).toBe('Create and edit tasks and Attach files');
    expect(summary.permissionsSummary(['tasks:write', 'attachments:write', 'docs:write', 'docs:archive', 'structure:write'])).toBe('Read and write');
    expect(CONNECTION_SCOPE_LABEL['docs:archive']).toBe('Archive and delete docs');
    expect(CONNECTION_SCOPE_HELP['attachments:write']).toBe('Attach, detach and upload files.');
    expect(summary.placesSummary([{ target: { kind: 'workspace' }, path: [] }])).toBe('Whole workspace');
    expect(summary.placesSummary([])).toBe('');
    expect(summary.placesSummary([space('1', 'Home')])).toBe('Home');
    expect(summary.placesSummary([space('1', 'Home'), space('2', 'Work')])).toBe('Home and Work');
    expect(summary.placesSummary([space('1', 'Home'), space('2', 'Work'), space('3', 'Study')])).toBe('Home, Work and 1 more');
    expect(summary.placesSummary([{ target: { kind: 'space', id: '9' }, path: [] }])).toBe('Place that no longer exists');
    expect(summary.CONNECTION_VALIDITY.map((option) => option.label)).toEqual(['30 days', '90 days', '1 year', 'No expiration']);
    expect(summary.CONNECTION_KIND_LABEL).toEqual({ token: 'Personal token', oauth: 'Authorized app' });
    const now = '2026-12-18T12:00:00.000Z';
    expect(summary.validityText({ expiresAt: null, revokedAt: null }, now)).toBe('No expiration');
    expect(summary.validityText({ expiresAt: '2027-01-10T12:00:00.000Z', revokedAt: null }, now)).toBe('Expires on Jan 10, 2027');
    expect(summary.validityText({ expiresAt: '2026-12-10T12:00:00.000Z', revokedAt: null }, now)).toBe('Expired on Dec 10, 2026');
    expect(summary.validityText({ expiresAt: null, revokedAt: '2026-12-10T12:00:00.000Z' }, now)).toBe('Revoked on Dec 10, 2026');
    expect(summary.createdConnectionNote([])).toContain('only reads');
    expect(summary.createdConnectionNote(['tasks:write'])).toContain('reads and writes');
  });

  it('[i18n:connections-en] the client instructions are translated and the commands are not', () => {
    const snippets = connectionClientSnippets('http://127.0.0.1:8787/mcp', 'psp_x');
    expect(snippets['claude-code'].text).toBe('claude mcp add --scope user --transport http physalis http://127.0.0.1:8787/mcp --header "Authorization: Bearer psp_x"');
    expect(snippets['claude-code'].where).toBe('Paste it in the terminal. --scope user makes Physalis available in any folder.');
    expect(snippets.codex.where).toBe('Add it to the ~/.codex/config.toml file.');
    expect(snippets.openbot.steps[0]?.text).toBe('Open Your settings › Connectors and MCP servers › MCP server.');
    expect(snippets.other.label).toBe('Other client');
  });

  it('[i18n:connections-en] the writes of a period, with 0, 1 and 2', () => {
    expect(writesSummary(NONE)).toBe('0 items created and 0 changes');
    expect(writesSummary({ ...NONE, created: 1, updated: 1, commented: 1, renamed: 1, archived: 1, trashed: 1, restored: 1, moved: 1 })).toBe(
      '1 item created, 1 change, 1 comment, 1 rename, 1 doc archived, 1 doc in Trash, 1 doc restored, and 1 move',
    );
    expect(writesSummary({ ...NONE, created: 2, updated: 2, commented: 2, renamed: 2, archived: 2, trashed: 2, restored: 2, moved: 2 })).toBe(
      '2 items created, 2 changes, 2 comments, 2 renames, 2 docs archived, 2 docs in Trash, 2 docs restored, and 2 moves',
    );
    expect(periodWritesText([])).toBe('No writes');
    expect(periodWritesText([{ operation: 'create_task', count: 1 }, { operation: 'add_comment', count: 2 }])).toBe('1 task created and 2 comments');
    expect(
      periodWritesText(
        (['create_task', 'create_doc', 'update_task', 'edit_doc', 'add_attachment', 'create_list', 'archive_doc'] as const).map((operation) => ({ operation, count: 2 })),
      ),
    ).toBe('2 tasks created, 2 docs created, 2 task changes, 2 doc edits, 2 attachments, 2 structure changes, and 2 docs archived, trashed or restored');
  });

  it('[i18n:connections-en] the verb of each write and the interval of a period', () => {
    const actions = ['created', 'renamed', 'archived', 'trashed', 'restored', 'moved', 'commented', 'updated'] as const;
    expect(actions.map((action) => actionText({ action, kind: 'task' }))).toEqual([
      'Created the task',
      'Renamed the task',
      'Archived the task',
      'Moved the task to Trash',
      'Restored the task',
      'Moved the task',
      'Commented',
      'Changed',
    ]);
    expect(actionText({ action: 'moved', kind: 'space' })).toBe('Reordered the space');
    const open = { state: 'open' as const, startedAt: '2026-12-18T12:02:00.000Z', lastWriteAt: '2026-12-18T12:40:00.000Z', endedAt: null };
    expect(periodInterval(open, '2026-12-18T12:45:00.000Z')).toMatch(/^since .+, in progress$/);
    expect(periodInterval({ ...open, state: 'closed' }, '2026-12-19T12:00:00.000Z')).toMatch(/^Dec 18, 2026.* to .+$/);
  });
});
