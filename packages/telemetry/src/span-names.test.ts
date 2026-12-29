import { describe, expect, it } from 'vitest';
import { sanitizeAttributes } from './allowlist.ts';
import { isSpanName, SPAN_NAMES } from './span-names.ts';
import { withSpan } from './with-span.ts';

describe('SPAN_NAMES', () => {
  it('lists the convention names in the object.verb format', () => {
    expect(Object.values(SPAN_NAMES).sort()).toEqual([
      'actors.list',
      'agent_session.create',
      'agent_session.end',
      'agent_session.extend',
      'agent_session.list',
      'agent_session.read',
      'ai.embed',
      'ai.generate',
      'ai_app_models.set',
      'ai_brain_ability.set',
      'ai_budget.release',
      'ai_budget.reserve',
      'ai_budget.settle',
      'ai_context.list',
      'ai_context.task',
      'ai_credential.remove',
      'ai_credential.set',
      'ai_policy.list',
      'ai_policy.local_only_lists',
      'ai_policy.set',
      'ai_settings.load',
      'ai_usage.read',
      'attachment.add',
      'attachment.list',
      'attachment.remove',
      'auth.change_password',
      'auth.first_access',
      'auth.login',
      'auth.login_identity',
      'auth.logout',
      'auth.throttle',
      'auth.update_profile',
      'backup.destination.check',
      'backup.migrate',
      'backup.restore',
      'backup.restore_drill',
      'backup.rotate_key',
      'backup.run',
      'backup_destination.read_for_ops',
      'backup_destination.update',
      'backup_lock.run',
      'backup_ops.heartbeat',
      'backup_ops_key.commit_rotation',
      'backup_ops_key.publish',
      'backup_ops_key.read',
      'backup_overview.read',
      'backup_run.close_orphans',
      'backup_run.discard_running',
      'backup_run.finish',
      'backup_run.start',
      'backup_sealing_key.read',
      'backup_snapshot.run',
      'backup_state.read_for_ops',
      'backup_validation.record',
      'backup_validation.request',
      'backup_validation.take',
      'change_feed.connect',
      'chat.answer',
      'chat.context_expand',
      'chat.context_options',
      'chat.conversation_create',
      'chat.conversation_delete',
      'chat.conversation_list',
      'chat.conversation_read',
      'chat.conversation_rename',
      'chat.rate',
      'chat.source_read',
      'chat.sources_describe',
      'chat.tasks_list',
      'chat.tool',
      'chat.turn_check',
      'chat.turn_finish',
      'chat.turn_start',
      'chat.unrate',
      'chat_edit.apply',
      'chat_edit.undo',
      'chat_export.run',
      'chat_proposal.accept',
      'chat_proposal.discard',
      'chat_usage.read',
      'checklist.create',
      'checklist.delete',
      'checklist.list',
      'checklist.rename',
      'checklist_item.add',
      'checklist_item.delete',
      'checklist_item.reorder',
      'checklist_item.update',
      'collab.apply_operation',
      'collab.authenticate',
      'collab.load',
      'collab.store',
      'comment.create',
      'comment.delete',
      'comment.edit',
      'comment.list',
      'doc.append',
      'doc.archive',
      'doc.create',
      'doc.delete',
      'doc.edit',
      'doc.list',
      'doc.list_archived',
      'doc.move',
      'doc.purge',
      'doc.read',
      'doc.rename',
      'doc.restore',
      'doc.restore_from_trash',
      'doc_version.list',
      'doc_version.prune',
      'doc_version.read',
      'doc_version.restore',
      'eval.record',
      'extract.file',
      'extract.run',
      'favorite.list',
      'favorite.set',
      'favorite.unset',
      'field.create',
      'field.delete',
      'field.list',
      'field.update',
      'file.cleanup',
      'file.discard',
      'file.open',
      'file.upload',
      'folder.create',
      'folder.move',
      'folder.rename',
      'github.sync',
      'github_credential.remove',
      'github_credential.set',
      'github_settings.read',
      'golden.decide',
      'golden.list',
      'graph.expand',
      'hierarchy.list_ids_under_root',
      'hierarchy.list_statuses',
      'hierarchy.read',
      'import.begin',
      'import.finish',
      'import.read',
      'import.record_note',
      'import.retry_request',
      'import.retry_run',
      'index.publish',
      'index.sweep',
      'job.run',
      'link.extract',
      'link.sweep',
      'list.create',
      'list.move',
      'list.rename',
      'mcp_resource.read',
      'mcp_token.authenticate',
      'mcp_token.create',
      'mcp_token.list',
      'mcp_token.revoke',
      'mcp_tool.call',
      'my_work.read',
      'notification.cleanup',
      'notification.list',
      'notification.read',
      'notification.read_all',
      'notification.unread_count',
      'oauth_client.read',
      'oauth_client.register',
      'oauth_client.store',
      'oauth_request.approve',
      'oauth_request.create',
      'oauth_request.deny',
      'oauth_request.read',
      'oauth_token.authenticate',
      'oauth_token.exchange',
      'oauth_token.refresh',
      'oauth_token.revoke',
      'plan.approve',
      'plan.get',
      'plan.list',
      'plan.propose',
      'plan.reject',
      'pull_request.link',
      'pull_request.list',
      'pull_request.unlink',
      'reminder.create',
      'reminder.delete',
      'reminder.dispatch',
      'reminder.list',
      'reminder.retry',
      'search.hybrid',
      'search.lexical',
      'search.semantic',
      'session.undo',
      'session.undo_preview',
      'space.create',
      'space.rename',
      'space.reorder',
      'status.create',
      'status.delete',
      'status.list',
      'status.reorder',
      'status.replace',
      'status.update',
      'tag.create',
      'tag.delete',
      'tag.list',
      'tag.update',
      'task.activity',
      'task.archive',
      'task.bulk_update',
      'task.bulk_update_undo',
      'task.create',
      'task.delete',
      'task.list',
      'task.list_archived',
      'task.list_trash',
      'task.move',
      'task.move_undo',
      'task.purge',
      'task.read',
      'task.reorder',
      'task.restore',
      'task.restore_from_trash',
      'task.set_parent',
      'task.subtasks',
      'task.update',
      'task_fields.list',
      'task_fields.set',
      'task_links.add',
      'task_links.candidates',
      'task_links.list',
      'task_links.remove',
      'task_recurrence.get',
      'task_recurrence.set',
      'task_recurrence.spawn',
      'task_tags.list',
      'task_tags.set',
      'trash.purge',
      'view.create',
      'view.delete',
      'view.list',
      'view.save_origin',
      'view.update',
    ]);
    for (const name of Object.values(SPAN_NAMES)) {
      expect(name).toMatch(/^[a-z_]+(\.[a-z_]+)+$/);
    }
  });

  it('isSpanName accepts only the convention names', () => {
    expect(isSpanName('task.create')).toBe(true);
    expect(isSpanName('create.task')).toBe(false);
    expect(isSpanName('')).toBe(false);
  });
});

describe('screen read spans', () => {
  it('hierarchy.read, task.list, task.subtasks, task.activity and my_work.read are in SPAN_NAMES', () => {
    expect(SPAN_NAMES).toMatchObject({
      hierarchyRead: 'hierarchy.read',
      taskList: 'task.list',
      taskSubtasks: 'task.subtasks',
      taskActivity: 'task.activity',
      myWorkRead: 'my_work.read',
    });
    for (const name of ['hierarchy.read', 'task.list', 'task.subtasks', 'task.activity', 'my_work.read']) {
      expect(isSpanName(name)).toBe(true);
    }
    expect(isSpanName('my_work.list')).toBe(false);
  });
});

describe('[telemetry:span-task-update] update_task span', () => {
  const attributes = { workspace_id: '019a0000-0000-7000-8000-000000000001', session_id: 'none', feature: 'tasks' };

  it('[telemetry:span-task-update] task.update is in SPAN_NAMES and passes the name check', () => {
    expect(SPAN_NAMES.taskUpdate).toBe('task.update');
    expect(isSpanName('task.update')).toBe(true);
    expect(isSpanName('task.updated')).toBe(false);
  });

  it('[telemetry:span-task-update] withSpan accepts task.update with the convention attributes and runs the function', async () => {
    await expect(withSpan(SPAN_NAMES.taskUpdate, attributes, () => Promise.resolve('done'))).resolves.toBe('done');
  });
});

describe('[telemetry:span-comments] comment spans', () => {
  const attributes = { workspace_id: '019a0000-0000-7000-8000-000000000001', session_id: 'none', feature: 'comments' };
  const names = ['comment.list', 'comment.create', 'comment.edit', 'comment.delete'];

  it('[telemetry:span-comments] the four names are in SPAN_NAMES and pass the name check', () => {
    expect(SPAN_NAMES).toMatchObject({
      commentList: 'comment.list',
      commentCreate: 'comment.create',
      commentEdit: 'comment.edit',
      commentDelete: 'comment.delete',
    });
    for (const name of names) expect(isSpanName(name)).toBe(true);
    expect(isSpanName('comment.update')).toBe(false);
  });

  it('[telemetry:span-comments] withSpan accepts the four names with the comments feature and runs the function', async () => {
    for (const name of [SPAN_NAMES.commentList, SPAN_NAMES.commentCreate, SPAN_NAMES.commentEdit, SPAN_NAMES.commentDelete]) {
      await expect(withSpan(name, attributes, () => Promise.resolve(name))).resolves.toBe(name);
    }
  });
});

describe('[telemetry:span-favorites] favorite spans', () => {
  const attributes = { workspace_id: '019a0000-0000-7000-8000-000000000001', session_id: 'none', feature: 'favorites' };

  it('[telemetry:span-favorites] the three names are in SPAN_NAMES and pass the name check', () => {
    expect(SPAN_NAMES).toMatchObject({ favoriteList: 'favorite.list', favoriteSet: 'favorite.set', favoriteUnset: 'favorite.unset' });
    for (const name of ['favorite.list', 'favorite.set', 'favorite.unset']) expect(isSpanName(name)).toBe(true);
    expect(isSpanName('favorite.delete')).toBe(false);
  });

  it('[telemetry:span-favorites] withSpan accepts the three names with the favorites feature and runs the function', async () => {
    for (const name of [SPAN_NAMES.favoriteList, SPAN_NAMES.favoriteSet, SPAN_NAMES.favoriteUnset]) {
      await expect(withSpan(name, attributes, () => Promise.resolve(name))).resolves.toBe(name);
    }
  });
});

describe('[telemetry:span-checklists] checklist spans', () => {
  const attributes = { workspace_id: '019a0000-0000-7000-8000-000000000001', session_id: 'none', feature: 'checklists' };
  const names = [
    'checklist.create',
    'checklist.rename',
    'checklist.delete',
    'checklist.list',
    'checklist_item.add',
    'checklist_item.update',
    'checklist_item.delete',
    'checklist_item.reorder',
  ];

  it('[telemetry:span-checklists] the eight names are in SPAN_NAMES and pass the name check', () => {
    expect(SPAN_NAMES).toMatchObject({
      checklistCreate: 'checklist.create',
      checklistRename: 'checklist.rename',
      checklistDelete: 'checklist.delete',
      checklistList: 'checklist.list',
      checklistItemAdd: 'checklist_item.add',
      checklistItemUpdate: 'checklist_item.update',
      checklistItemDelete: 'checklist_item.delete',
      checklistItemReorder: 'checklist_item.reorder',
    });
    for (const name of names) expect(isSpanName(name)).toBe(true);
    expect(isSpanName('checklist_item.move')).toBe(false);
  });

  it('[telemetry:span-checklists] withSpan accepts the eight names with the checklists feature and runs the function', async () => {
    for (const name of names) {
      if (!isSpanName(name)) throw new Error(name);
      await expect(withSpan(name, attributes, () => Promise.resolve(name))).resolves.toBe(name);
    }
  });
});

describe('structure write spans', () => {
  const attributes = { workspace_id: '019a0000-0000-7000-8000-000000000001', session_id: 'none', feature: 'structure' };

  it('space.reorder, folder.move, list.move and doc.move are in SPAN_NAMES and pass the name check', () => {
    expect(SPAN_NAMES).toMatchObject({ spaceReorder: 'space.reorder', folderMove: 'folder.move', listMove: 'list.move', docMove: 'doc.move' });
    for (const name of ['space.reorder', 'folder.move', 'list.move', 'doc.move']) expect(isSpanName(name)).toBe(true);
    expect(isSpanName('folder.moved')).toBe(false);
  });

  it('space.create, folder.create and list.create are in SPAN_NAMES and pass the name check', () => {
    expect(SPAN_NAMES).toMatchObject({ spaceCreate: 'space.create', folderCreate: 'folder.create', listCreate: 'list.create' });
    for (const name of ['space.create', 'folder.create', 'list.create']) expect(isSpanName(name)).toBe(true);
    expect(isSpanName('space.created')).toBe(false);
  });

  it('withSpan accepts the three names with the convention attributes and runs the function', async () => {
    for (const name of [SPAN_NAMES.spaceCreate, SPAN_NAMES.folderCreate, SPAN_NAMES.listCreate]) {
      await expect(withSpan(name, attributes, () => Promise.resolve(name))).resolves.toBe(name);
    }
  });
});

describe('MCP token and creation session spans', () => {
  const attributes = { workspace_id: '019a0000-0000-7000-8000-000000000001', session_id: 'none', feature: 'agents' };
  const names = [
    'mcp_token.create',
    'mcp_token.list',
    'mcp_token.revoke',
    'mcp_token.authenticate',
    'agent_session.create',
    'agent_session.end',
    'agent_session.extend',
    'agent_session.list',
    'agent_session.read',
  ];

  it('the token and session names are in SPAN_NAMES and pass the name check', () => {
    expect(SPAN_NAMES).toMatchObject({
      mcpTokenCreate: 'mcp_token.create',
      mcpTokenList: 'mcp_token.list',
      mcpTokenRevoke: 'mcp_token.revoke',
      mcpTokenAuthenticate: 'mcp_token.authenticate',
      agentSessionCreate: 'agent_session.create',
      agentSessionEnd: 'agent_session.end',
      agentSessionExtend: 'agent_session.extend',
      agentSessionList: 'agent_session.list',
      agentSessionRead: 'agent_session.read',
    });
    for (const name of names) expect(isSpanName(name)).toBe(true);
    expect(isSpanName('agent_session.open')).toBe(false);
  });

  it('withSpan accepts each name with the convention attributes and runs the function', async () => {
    for (const name of names.filter(isSpanName)) {
      await expect(withSpan(name, attributes, () => Promise.resolve(name))).resolves.toBe(name);
    }
  });
});

describe('MCP tool call span', () => {
  const attributes = { workspace_id: '019a0000-0000-7000-8000-000000000001', session_id: 'none', feature: 'mcp' };

  it('[telemetry:span-doc-resource] mcp_resource.read is in SPAN_NAMES and passes the name check', () => {
    expect(SPAN_NAMES.mcpResourceRead).toBe('mcp_resource.read');
    expect(isSpanName('mcp_resource.read')).toBe(true);
  });

  it('mcp_tool.call is in SPAN_NAMES and passes the name check', () => {
    expect(SPAN_NAMES.mcpToolCall).toBe('mcp_tool.call');
    expect(isSpanName('mcp_tool.call')).toBe(true);
    expect(isSpanName('mcp.tool_call')).toBe(false);
  });

  it('withSpan accepts mcp_tool.call with the convention attributes and runs the function', async () => {
    await expect(withSpan(SPAN_NAMES.mcpToolCall, attributes, () => Promise.resolve('done'))).resolves.toBe('done');
  });
});

describe('reorder_task span', () => {
  it('task.reorder is in SPAN_NAMES and passes the name check', () => {
    expect(SPAN_NAMES.taskReorder).toBe('task.reorder');
    expect(isSpanName('task.reorder')).toBe(true);
    expect(isSpanName('reorder.task')).toBe(false);
  });
});

describe('move and reparent spans', () => {
  it('task.move, task.move_undo and task.set_parent are in SPAN_NAMES and pass the name check', () => {
    expect(SPAN_NAMES).toMatchObject({ taskMove: 'task.move', taskMoveUndo: 'task.move_undo', taskSetParent: 'task.set_parent' });
    for (const name of ['task.move', 'task.move_undo', 'task.set_parent']) expect(isSpanName(name)).toBe(true);
    expect(isSpanName('task.reparent')).toBe(false);
  });
});

describe('batch spans', () => {
  it('[telemetry:span-batch] task.bulk_update and task.bulk_update_undo are in SPAN_NAMES and pass the name check', () => {
    expect(SPAN_NAMES).toMatchObject({ taskBulkUpdate: 'task.bulk_update', taskBulkUpdateUndo: 'task.bulk_update_undo' });
    for (const name of ['task.bulk_update', 'task.bulk_update_undo']) expect(isSpanName(name)).toBe(true);
    expect(isSpanName('task.bulk')).toBe(false);
  });
});

describe('archive and restore spans', () => {
  it('[telemetry:span-archive-restore] task.archive, task.restore and task.list_archived are in SPAN_NAMES and pass the name check', () => {
    expect(SPAN_NAMES).toMatchObject({ taskArchive: 'task.archive', taskRestore: 'task.restore', taskListArchived: 'task.list_archived' });
    for (const name of ['task.archive', 'task.restore', 'task.list_archived']) expect(isSpanName(name)).toBe(true);
    expect(isSpanName('task.unarchive')).toBe(false);
  });
});

describe('Trash spans', () => {
  it('[telemetry:span-trash] task.delete, task.restore_from_trash, task.purge, task.list_trash and trash.purge are in SPAN_NAMES and pass the name check', () => {
    expect(SPAN_NAMES).toMatchObject({
      taskDelete: 'task.delete',
      taskRestoreFromTrash: 'task.restore_from_trash',
      taskPurge: 'task.purge',
      taskListTrash: 'task.list_trash',
      trashPurge: 'trash.purge',
    });
    for (const name of ['task.delete', 'task.restore_from_trash', 'task.purge', 'task.list_trash', 'trash.purge']) expect(isSpanName(name)).toBe(true);
    expect(isSpanName('task.trash')).toBe(false);
  });
});

describe('session undo spans', () => {
  const attributes = { workspace_id: '019a0000-0000-7000-8000-000000000001', session_id: '019a0000-0000-7000-8000-000000000002', feature: 'agents' };

  it('session.undo_preview and session.undo are in SPAN_NAMES and pass the name check', () => {
    expect(SPAN_NAMES).toMatchObject({ sessionUndoPreview: 'session.undo_preview', sessionUndo: 'session.undo' });
    for (const name of ['session.undo_preview', 'session.undo']) expect(isSpanName(name)).toBe(true);
    expect(isSpanName('session.revert')).toBe(false);
  });

  it('withSpan accepts the two names with the id of the undone session and runs the function', async () => {
    for (const name of [SPAN_NAMES.sessionUndoPreview, SPAN_NAMES.sessionUndo]) {
      await expect(withSpan(name, attributes, () => Promise.resolve(name))).resolves.toBe(name);
    }
  });
});

describe('[telemetry:span-docs] doc spans', () => {
  const attributes = { workspace_id: '019a0000-0000-7000-8000-000000000001', session_id: 'none', feature: 'docs' };

  it('[telemetry:span-docs] doc.create, doc.read, doc.list and doc.rename are in SPAN_NAMES and pass the name check', () => {
    expect(SPAN_NAMES).toMatchObject({ docCreate: 'doc.create', docRead: 'doc.read', docList: 'doc.list', docRename: 'doc.rename' });
    for (const name of ['doc.create', 'doc.read', 'doc.list', 'doc.rename']) expect(isSpanName(name)).toBe(true);
    expect(isSpanName('doc.renamed')).toBe(false);
  });

  it('[telemetry:span-docs] withSpan accepts the four names with the convention attributes and runs the function', async () => {
    for (const name of [SPAN_NAMES.docCreate, SPAN_NAMES.docRead, SPAN_NAMES.docList, SPAN_NAMES.docRename]) {
      await expect(withSpan(name, attributes, () => Promise.resolve(name))).resolves.toBe(name);
    }
  });
});

describe('[telemetry:span-doc-versions] spans of the doc version history', () => {
  const attributes = { workspace_id: '019a0000-0000-7000-8000-000000000001', session_id: 'none', feature: 'docs' };
  const names = ['doc_version.list', 'doc_version.read', 'doc_version.restore', 'doc_version.prune'];

  it('[telemetry:span-doc-versions] the four names are in SPAN_NAMES in the object.verb format and pass the name check', () => {
    expect(SPAN_NAMES).toMatchObject({
      docVersionList: 'doc_version.list',
      docVersionRead: 'doc_version.read',
      docVersionRestore: 'doc_version.restore',
      docVersionPrune: 'doc_version.prune',
    });
    for (const name of names) {
      expect(name).toMatch(/^[a-z_]+\.[a-z_]+$/);
      expect(isSpanName(name)).toBe(true);
    }
    expect(isSpanName('doc_version.restored')).toBe(false);
  });

  it('[telemetry:span-doc-versions] the spans run with the convention attributes and leave no content, ref nor version id on export', async () => {
    for (const name of [SPAN_NAMES.docVersionList, SPAN_NAMES.docVersionRead, SPAN_NAMES.docVersionRestore, SPAN_NAMES.docVersionPrune]) {
      await expect(withSpan(name, attributes, () => Promise.resolve(name))).resolves.toBe(name);
    }
    const exported: Record<string, unknown> = { ...attributes, content_md: 'Doc text', 'doc.ref': 'DOC-1', version_id: '019a0000-0000-7000-8000-000000000002' };
    sanitizeAttributes(exported);
    expect(exported).toEqual(attributes);
  });
});

describe('[telemetry:span-restore-doc] spans for restoring and listing archived docs', () => {
  const attributes = { workspace_id: '019a0000-0000-7000-8000-000000000001', session_id: 'none', feature: 'docs' };

  it('[telemetry:span-restore-doc] doc.restore and doc.list_archived are in SPAN_NAMES, pass the name check and run with the convention attributes', async () => {
    expect(SPAN_NAMES).toMatchObject({ docRestore: 'doc.restore', docListArchived: 'doc.list_archived' });
    for (const name of ['doc.restore', 'doc.list_archived']) expect(isSpanName(name)).toBe(true);
    expect(isSpanName('doc.restored')).toBe(false);
    for (const name of [SPAN_NAMES.docRestore, SPAN_NAMES.docListArchived]) {
      await expect(withSpan(name, attributes, () => Promise.resolve(name))).resolves.toBe(name);
    }
  });
});

describe('[telemetry:span-collaboration] collaboration server and append spans', () => {
  const attributes = { workspace_id: '019a0000-0000-7000-8000-000000000001', session_id: 'none', feature: 'docs' };
  const names = [
    SPAN_NAMES.collabAuthenticate,
    SPAN_NAMES.collabLoad,
    SPAN_NAMES.collabStore,
    SPAN_NAMES.collabApplyOperation,
    SPAN_NAMES.docAppend,
  ];

  it('[telemetry:span-collaboration] the five new names are in SPAN_NAMES and pass the name check', () => {
    expect(SPAN_NAMES).toMatchObject({
      collabAuthenticate: 'collab.authenticate',
      collabLoad: 'collab.load',
      collabStore: 'collab.store',
      collabApplyOperation: 'collab.apply_operation',
      docAppend: 'doc.append',
    });
    for (const name of names) expect(isSpanName(name)).toBe(true);
    expect(isSpanName('collab.connect')).toBe(false);
  });

  it('[telemetry:span-collaboration] withSpan accepts the names with the convention attributes, and text, cookie and document name do not leave the process', async () => {
    for (const name of names) await expect(withSpan(name, attributes, () => Promise.resolve(name))).resolves.toBe(name);
    const exported = {
      ...attributes,
      'doc.title': 'Secret Plan',
      'doc.content_md': 'Doc text',
      'collab.document_name': '019a0000-0000-7000-8000-000000000001:019a0000-0000-7000-8000-000000000002',
      'http.request.header.cookie': 'physalis_session=abc',
    };
    sanitizeAttributes(exported);
    expect(exported).toEqual(attributes);
  });
});

describe('[telemetry:span-views] saved view spans', () => {
  const attributes = { workspace_id: '019a0000-0000-7000-8000-000000000001', session_id: 'none', feature: 'views' };
  const names = ['view.list', 'view.create', 'view.update', 'view.delete', 'view.save_origin'] as const;

  it('[telemetry:span-views] the five names are in SPAN_NAMES and pass the name check', () => {
    expect(SPAN_NAMES).toMatchObject({
      viewList: 'view.list',
      viewCreate: 'view.create',
      viewUpdate: 'view.update',
      viewDelete: 'view.delete',
      viewSaveOrigin: 'view.save_origin',
    });
    for (const name of names) expect(isSpanName(name)).toBe(true);
    expect(isSpanName('view.rename')).toBe(false);
  });

  it('[telemetry:span-views] withSpan accepts the names with the convention attributes, and the name and options of the view do not leave the process', async () => {
    for (const name of names) await expect(withSpan(name, attributes, () => Promise.resolve(name))).resolves.toBe(name);
    const exported = { ...attributes, 'view.name': 'My view', 'view.options': '{"groupBy":"status"}' };
    sanitizeAttributes(exported);
    expect(exported).toEqual(attributes);
  });
});

describe('[telemetry:span-plans] plan spans', () => {
  it('[telemetry:span-plans] the five names are in SPAN_NAMES and pass the name check', () => {
    expect(SPAN_NAMES).toMatchObject({
      planPropose: 'plan.propose',
      planList: 'plan.list',
      planGet: 'plan.get',
      planApprove: 'plan.approve',
      planReject: 'plan.reject',
    });
    for (const name of ['plan.propose', 'plan.list', 'plan.get', 'plan.approve', 'plan.reject']) expect(isSpanName(name)).toBe(true);
    expect(isSpanName('plan.apply')).toBe(false);
  });
});

describe('[telemetry:span-key-rotation] backup key rotation spans', () => {
  it('[telemetry:span-key-rotation] the three names are in SPAN_NAMES and pass the name check', () => {
    expect(SPAN_NAMES).toMatchObject({
      backupRotateKey: 'backup.rotate_key',
      backupOpsKeyRead: 'backup_ops_key.read',
      backupOpsKeyCommitRotation: 'backup_ops_key.commit_rotation',
    });
    for (const name of ['backup.rotate_key', 'backup_ops_key.read', 'backup_ops_key.commit_rotation']) expect(isSpanName(name)).toBe(true);
    expect(isSpanName('backup_ops_key.rotate')).toBe(false);
  });
});

describe('[telemetry:span-doc-trash] spans for archiving docs and the doc trash', () => {
  const attributes = { workspace_id: '019a0000-0000-7000-8000-000000000001', session_id: 'none', feature: 'docs' };

  it('[telemetry:span-doc-trash] doc.archive, doc.delete, doc.restore_from_trash and doc.purge are in SPAN_NAMES, pass the name check and run with the convention attributes', async () => {
    expect(SPAN_NAMES).toMatchObject({ docArchive: 'doc.archive', docDelete: 'doc.delete', docRestoreFromTrash: 'doc.restore_from_trash', docPurge: 'doc.purge' });
    for (const name of ['doc.archive', 'doc.delete', 'doc.restore_from_trash', 'doc.purge']) expect(isSpanName(name)).toBe(true);
    expect(isSpanName('doc.trash')).toBe(false);
    for (const name of [SPAN_NAMES.docArchive, SPAN_NAMES.docDelete, SPAN_NAMES.docRestoreFromTrash, SPAN_NAMES.docPurge]) {
      await expect(withSpan(name, attributes, () => Promise.resolve(name))).resolves.toBe(name);
    }
  });
});

describe('[telemetry:span-brain-abilities] span of the switches of what the Brain can do', () => {
  const attributes = { workspace_id: '019a0000-0000-7000-8000-000000000001', session_id: 'none', feature: 'ai' };

  it('[telemetry:span-brain-abilities] ai_brain_ability.set is in SPAN_NAMES, in the object.verb format, and passes the name check', () => {
    expect(SPAN_NAMES.aiBrainAbilitySet).toBe('ai_brain_ability.set');
    expect(isSpanName('ai_brain_ability.set')).toBe(true);
    expect(isSpanName('ai_brain_abilities.set')).toBe(false);
  });

  it('[telemetry:span-brain-abilities] the span carries only the convention attributes: never the group nor the value', async () => {
    await expect(withSpan(SPAN_NAMES.aiBrainAbilitySet, attributes, () => Promise.resolve('done'))).resolves.toBe('done');
    const exported = { ...attributes, 'brain.group': 'structure', 'brain.enabled': false };
    sanitizeAttributes(exported);
    expect(exported).toEqual(attributes);
  });
});

describe('[telemetry:span-oauth] OAuth spans of the MCP clients', () => {
  const attributes = { workspace_id: 'none', session_id: 'none', feature: 'agents' };
  const names = [
    'oauth_client.register',
    'oauth_client.read',
    'oauth_client.store',
    'oauth_request.create',
    'oauth_request.read',
    'oauth_request.approve',
    'oauth_request.deny',
    'oauth_token.exchange',
    'oauth_token.refresh',
    'oauth_token.revoke',
    'oauth_token.authenticate',
  ];

  it('[telemetry:span-oauth] the eleven names are in SPAN_NAMES and pass the name check', () => {
    expect(SPAN_NAMES).toMatchObject({
      oauthClientRegister: 'oauth_client.register',
      oauthClientRead: 'oauth_client.read',
      oauthClientStore: 'oauth_client.store',
      oauthRequestCreate: 'oauth_request.create',
      oauthRequestRead: 'oauth_request.read',
      oauthRequestApprove: 'oauth_request.approve',
      oauthRequestDeny: 'oauth_request.deny',
      oauthTokenExchange: 'oauth_token.exchange',
      oauthTokenRefresh: 'oauth_token.refresh',
      oauthTokenRevoke: 'oauth_token.revoke',
      oauthTokenAuthenticate: 'oauth_token.authenticate',
    });
    for (const name of names) expect(isSpanName(name)).toBe(true);
  });

  it('[telemetry:span-oauth] withSpan accepts each name with the convention attributes and runs the function', async () => {
    for (const name of names.filter(isSpanName)) {
      await expect(withSpan(name, attributes, () => Promise.resolve(name))).resolves.toBe(name);
    }
  });
});
