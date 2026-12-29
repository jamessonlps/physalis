import { CONNECTION_SCOPES, SESSION_WRITE_OPERATIONS } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { AGENT_WRITES, AGENT_WRITES_OUTSIDE_HISTORY, missingScopeOf, SCOPE_OF_WRITE, scopesOfWrite, type AgentWriteName } from './agent-scope.ts';

const writesOf = (scope: (typeof CONNECTION_SCOPES)[number]): AgentWriteName[] => AGENT_WRITES.filter((write) => SCOPE_OF_WRITE[write].includes(scope));

describe('[core:connection-scope-of-write] the scope each agent write needs', () => {
  it('[core:connection-scope-of-write] every agent write, the history ones and the four outside it, has at least one scope', () => {
    expect(AGENT_WRITES).toEqual([...SESSION_WRITE_OPERATIONS, ...AGENT_WRITES_OUTSIDE_HISTORY]);
    expect(Object.keys(SCOPE_OF_WRITE).sort()).toEqual([...AGENT_WRITES].sort());
    for (const write of AGENT_WRITES) expect(scopesOfWrite(write).length).toBeGreaterThan(0);
  });

  it('[core:connection-scope-of-write] each scope opens its group of writes', () => {
    expect(writesOf('attachments:write')).toEqual(['add_attachment', 'remove_attachment']);
    expect(writesOf('docs:archive')).toEqual(['archive_doc', 'delete_doc', 'restore_doc', 'restore_doc_from_trash']);
    expect(writesOf('docs:write')).toEqual(['create_doc', 'append_to_doc', 'edit_doc', 'rename_doc', 'begin_import', 'record_import_note', 'finish_import']);
    expect(writesOf('structure:write')).toEqual([
      'create_space',
      'create_folder',
      'create_list',
      'rename_space',
      'rename_folder',
      'rename_list',
      'move_folder',
      'move_list',
      'move_doc',
      'reorder_space',
    ]);
    expect(writesOf('tasks:write')).toEqual(expect.arrayContaining(['create_task', 'update_task', 'add_comment', 'add_link', 'set_recurrence', 'add_reminder', 'propose_plan']));
  });

  it('[core:connection-scope-of-write] only the import takes either of two scopes; plans and doc links stay under tasks:write and moving a doc under structure:write', () => {
    const twoScopes = AGENT_WRITES.filter((write) => SCOPE_OF_WRITE[write].length > 1);
    expect(twoScopes).toEqual(['begin_import', 'record_import_note', 'finish_import']);
    expect(scopesOfWrite('begin_import')).toEqual(['tasks:write', 'docs:write']);
    expect(scopesOfWrite('propose_plan')).toEqual(['tasks:write']);
    expect(scopesOfWrite('add_link')).toEqual(['tasks:write']);
    expect(scopesOfWrite('move_doc')).toEqual(['structure:write']);
    expect(scopesOfWrite('rename_doc')).toEqual(['docs:write']);
  });

  it('[core:connection-scope-of-write] the missing scope is null when any required one is granted, otherwise the first one asked', () => {
    expect(missingScopeOf(['tasks:write'], ['tasks:write'])).toBeNull();
    expect(missingScopeOf(['docs:write'], ['tasks:write', 'docs:write'])).toBeNull();
    expect(missingScopeOf([], ['docs:write'])).toBe('docs:write');
    expect(missingScopeOf(['tasks:write', 'attachments:write'], ['docs:write'])).toBe('docs:write');
    expect(missingScopeOf(['structure:write'], ['tasks:write', 'docs:write'])).toBe('tasks:write');
    expect(missingScopeOf([...CONNECTION_SCOPES], scopesOfWrite('delete_doc'))).toBeNull();
  });
});
