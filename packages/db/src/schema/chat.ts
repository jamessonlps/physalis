import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { activity } from './activity.ts';
import { aiUsage } from './ai-usage.ts';
import { code, createdAt, hex32, primaryId, timestampTz, trimmedText, workspaceId } from './columns.ts';
import { chatFeedbackReason, chatMessageStatus, chatRatingValue, chatRole, itemType } from './enums.ts';
import { CHAT_STRUCTURE_ACTIONS } from '@physalis/contracts';
import { docOperations, docs } from './docs.ts';
import { folders, lists, spaces } from './hierarchy.ts';
import { actors } from './identity.ts';
import { items } from './items.ts';
import { CHAT_MESSAGE_MAX_BYTES, FEEDBACK_NOTE_MAX } from './limits.ts';

export const chatConversations = pgTable(
  'chat_conversations',
  {
    itemId: uuid('item_id').primaryKey(),
    workspaceId: workspaceId(),
    itemType: itemType('item_type').notNull().default('chat'),
    provider: text('provider'),
    model: text('model'),
    searchable: boolean('searchable').notNull().default(false),
    lastMessageAt: timestampTz('last_message_at'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'chat_conversations_item_fk',
      columns: [t.workspaceId, t.itemId, t.itemType],
      foreignColumns: [items.workspaceId, items.id, items.type],
    }),
    unique('chat_conversations_workspace_item_unique').on(t.workspaceId, t.itemId),
    index('chat_conversations_recent_idx').on(t.workspaceId, t.lastMessageAt.desc(), t.itemId),
    check('chat_conversations_item_type_check', sql`${t.itemType} = 'chat'`),
    check('chat_conversations_selection_check', sql`num_nonnulls(${t.provider}, ${t.model}) in (0, 2)`),
    check('chat_conversations_provider_check', code(t.provider)),
    check('chat_conversations_model_check', trimmedText(t.model, 200)),
  ],
);

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    conversationItemId: uuid('conversation_item_id').notNull(),
    seq: integer('seq').notNull(),
    role: chatRole('role').notNull(),
    authorActorId: uuid('author_actor_id'),
    parts: jsonb('parts').notNull(),
    status: chatMessageStatus('status'),
    provider: text('provider'),
    model: text('model'),
    usageId: uuid('usage_id'),
    traceId: text('trace_id'),
    errorCode: text('error_code'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'chat_messages_conversation_fk',
      columns: [t.workspaceId, t.conversationItemId],
      foreignColumns: [chatConversations.workspaceId, chatConversations.itemId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'chat_messages_author_fk',
      columns: [t.workspaceId, t.authorActorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    foreignKey({
      name: 'chat_messages_usage_fk',
      columns: [t.workspaceId, t.usageId],
      foreignColumns: [aiUsage.workspaceId, aiUsage.id],
    }),
    unique('chat_messages_workspace_id_unique').on(t.workspaceId, t.id),
    unique('chat_messages_workspace_id_role_unique').on(t.workspaceId, t.id, t.role),
    unique('chat_messages_conversation_seq_unique').on(t.workspaceId, t.conversationItemId, t.seq),
    check('chat_messages_seq_check', sql`${t.seq} >= 1`),
    check(
      'chat_messages_parts_check',
      sql`jsonb_typeof(${t.parts}) = 'array' and octet_length(${t.parts}::text) <= ${sql.raw(String(CHAT_MESSAGE_MAX_BYTES))}`,
    ),
    check('chat_messages_author_check', sql`(${t.role} = 'user') = (${t.authorActorId} is not null)`),
    check('chat_messages_status_check', sql`(${t.role} = 'assistant') = (${t.status} is not null)`),
    check('chat_messages_selection_check', sql`num_nonnulls(${t.provider}, ${t.model}) in (0, 2)`),
    check(
      'chat_messages_assistant_only_check',
      sql`${t.role} = 'assistant' or num_nonnulls(${t.provider}, ${t.model}, ${t.usageId}, ${t.errorCode}) = 0`,
    ),
    check('chat_messages_failed_check', sql`(${t.status} is not distinct from 'failed') = (${t.errorCode} is not null)`),
    check('chat_messages_provider_check', code(t.provider)),
    check('chat_messages_model_check', trimmedText(t.model, 200)),
    check('chat_messages_trace_check', hex32(t.traceId)),
    check('chat_messages_error_code_check', code(t.errorCode)),
  ],
);

export const chatRatings = pgTable(
  'chat_ratings',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    messageId: uuid('message_id').notNull(),
    messageRole: chatRole('message_role').notNull().default('assistant'),
    actorId: uuid('actor_id').notNull(),
    rating: chatRatingValue('rating').notNull(),
    reason: chatFeedbackReason('reason'),
    note: text('note'),
    createdAt: createdAt(),
    updatedAt: timestampTz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'chat_ratings_message_fk',
      columns: [t.workspaceId, t.messageId, t.messageRole],
      foreignColumns: [chatMessages.workspaceId, chatMessages.id, chatMessages.role],
    }).onDelete('cascade'),
    foreignKey({
      name: 'chat_ratings_actor_fk',
      columns: [t.workspaceId, t.actorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    unique('chat_ratings_workspace_id_unique').on(t.workspaceId, t.id),
    unique('chat_ratings_message_actor_unique').on(t.workspaceId, t.messageId, t.actorId),
    check('chat_ratings_message_role_check', sql`${t.messageRole} = 'assistant'`),
    check('chat_ratings_down_only_check', sql`${t.rating} = 'down' or (${t.reason} is null and ${t.note} is null)`),
    check('chat_ratings_note_check', trimmedText(t.note, FEEDBACK_NOTE_MAX)),
  ],
);

export const chatTaskProposals = pgTable(
  'chat_task_proposals',
  {
    workspaceId: workspaceId(),
    messageId: uuid('message_id').notNull(),
    proposalId: uuid('proposal_id').notNull(),
    state: text('state').notNull(),
    listId: uuid('list_id'),
    taskIds: uuid('task_ids').array().notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
    decidedByActorId: uuid('decided_by_actor_id').notNull(),
  },
  (t) => [
    primaryKey({ name: 'chat_task_proposals_pk', columns: [t.workspaceId, t.proposalId] }),
    foreignKey({
      name: 'chat_task_proposals_message_fk',
      columns: [t.workspaceId, t.messageId],
      foreignColumns: [chatMessages.workspaceId, chatMessages.id],
    }).onDelete('cascade'),
    foreignKey({ name: 'chat_task_proposals_list_fk', columns: [t.workspaceId, t.listId], foreignColumns: [lists.workspaceId, lists.id] }),
    foreignKey({
      name: 'chat_task_proposals_decided_by_fk',
      columns: [t.workspaceId, t.decidedByActorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    check('chat_task_proposals_state_check', sql`${t.state} in ('accepted', 'discarded', 'superseded')`),
    check(
      'chat_task_proposals_outcome_check',
      sql`case when ${t.state} = 'accepted' then ${t.listId} is not null and cardinality(${t.taskIds}) between 1 and 20 else ${t.listId} is null and cardinality(${t.taskIds}) = 0 end`,
    ),
  ],
);

export const CHAT_EDITS_PER_ANSWER = 10;

export const chatTaskEdits = pgTable(
  'chat_task_edits',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    messageId: uuid('message_id').notNull(),
    messageRole: chatRole('message_role').notNull().default('assistant'),
    seq: integer('seq').notNull(),
    taskId: uuid('task_id').notNull(),
    taskType: itemType('task_type').notNull().default('task'),
    before: jsonb('before').notNull(),
    after: jsonb('after').notNull(),
    revisionAfter: integer('revision_after').notNull(),
    title: text('title').notNull(),
    changes: jsonb('changes').notNull(),
    activityId: uuid('activity_id').notNull(),
    requestedByActorId: uuid('requested_by_actor_id').notNull(),
    state: text('state').notNull().default('applied'),
    undoneAt: timestampTz('undone_at'),
    undoOccurrence: jsonb('undo_occurrence'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'chat_task_edits_message_fk',
      columns: [t.workspaceId, t.messageId, t.messageRole],
      foreignColumns: [chatMessages.workspaceId, chatMessages.id, chatMessages.role],
    }).onDelete('cascade'),
    foreignKey({
      name: 'chat_task_edits_task_fk',
      columns: [t.workspaceId, t.taskId, t.taskType],
      foreignColumns: [items.workspaceId, items.id, items.type],
    }).onDelete('cascade'),
    foreignKey({
      name: 'chat_task_edits_activity_fk',
      columns: [t.workspaceId, t.activityId],
      foreignColumns: [activity.workspaceId, activity.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'chat_task_edits_requested_by_fk',
      columns: [t.workspaceId, t.requestedByActorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    unique('chat_task_edits_workspace_id_unique').on(t.workspaceId, t.id),
    unique('chat_task_edits_message_seq_unique').on(t.workspaceId, t.messageId, t.seq),
    index('chat_task_edits_task_idx').on(t.workspaceId, t.taskId),
    check('chat_task_edits_message_role_check', sql`${t.messageRole} = 'assistant'`),
    check('chat_task_edits_task_type_check', sql`${t.taskType} = 'task'`),
    check('chat_task_edits_seq_check', sql`${t.seq} between 1 and ${sql.raw(String(CHAT_EDITS_PER_ANSWER))}`),
    check('chat_task_edits_changes_check', sql`jsonb_typeof(${t.before}) = 'object' and jsonb_typeof(${t.after}) = 'object' and ${t.after} <> '{}'::jsonb`),
    check('chat_task_edits_revision_check', sql`${t.revisionAfter} >= 1`),
    check('chat_task_edits_state_check', sql`${t.state} in ('applied', 'undone')`),
    check('chat_task_edits_undone_check', sql`(${t.state} = 'undone') = (${t.undoneAt} is not null)`),
    check('chat_task_edits_card_check', sql`length(${t.title}) between 1 and 500 and case when jsonb_typeof(${t.changes}) = 'array' then jsonb_array_length(${t.changes}) between 1 and 9 else false end`),
    check('chat_task_edits_undo_occurrence_check', sql`${t.undoOccurrence} is null or (${t.state} = 'undone' and jsonb_typeof(${t.undoOccurrence}) = 'object')`),
  ],
);

export const CHAT_DOC_ACTIONS = ['archive', 'delete', 'restore', 'restore_from_trash'] as const;

export const CHAT_DOC_STATES = ['active', 'archived', 'trash', 'archived_trash'] as const;

const quoted = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));

export const chatDocActions = pgTable(
  'chat_doc_actions',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    messageId: uuid('message_id').notNull(),
    messageRole: chatRole('message_role').notNull().default('assistant'),
    seq: integer('seq').notNull(),
    docId: uuid('doc_id').notNull(),
    docType: itemType('doc_type').notNull().default('doc'),
    action: text('action').notNull(),
    stateBefore: text('state_before').notNull(),
    stateAfter: text('state_after').notNull(),
    title: text('title').notNull(),
    activityId: uuid('activity_id').notNull(),
    requestedByActorId: uuid('requested_by_actor_id').notNull(),
    state: text('state').notNull().default('applied'),
    undoneAt: timestampTz('undone_at'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'chat_doc_actions_message_fk',
      columns: [t.workspaceId, t.messageId, t.messageRole],
      foreignColumns: [chatMessages.workspaceId, chatMessages.id, chatMessages.role],
    }).onDelete('cascade'),
    foreignKey({
      name: 'chat_doc_actions_doc_fk',
      columns: [t.workspaceId, t.docId, t.docType],
      foreignColumns: [items.workspaceId, items.id, items.type],
    }).onDelete('cascade'),
    foreignKey({
      name: 'chat_doc_actions_activity_fk',
      columns: [t.workspaceId, t.activityId],
      foreignColumns: [activity.workspaceId, activity.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'chat_doc_actions_requested_by_fk',
      columns: [t.workspaceId, t.requestedByActorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    unique('chat_doc_actions_workspace_id_unique').on(t.workspaceId, t.id),
    unique('chat_doc_actions_message_seq_unique').on(t.workspaceId, t.messageId, t.seq),
    index('chat_doc_actions_doc_idx').on(t.workspaceId, t.docId),
    check('chat_doc_actions_message_role_check', sql`${t.messageRole} = 'assistant'`),
    check('chat_doc_actions_doc_type_check', sql`${t.docType} = 'doc'`),
    check('chat_doc_actions_seq_check', sql`${t.seq} between 1 and ${sql.raw(String(CHAT_EDITS_PER_ANSWER))}`),
    check('chat_doc_actions_action_check', sql`${t.action} in (${quoted(CHAT_DOC_ACTIONS)})`),
    check('chat_doc_actions_states_check', sql`${t.stateBefore} in (${quoted(CHAT_DOC_STATES)}) and ${t.stateAfter} in (${quoted(CHAT_DOC_STATES)}) and ${t.stateBefore} <> ${t.stateAfter}`),
    check('chat_doc_actions_title_check', sql`length(${t.title}) between 1 and 500`),
    check('chat_doc_actions_state_check', sql`${t.state} in ('applied', 'undone')`),
    check('chat_doc_actions_undone_check', sql`(${t.state} = 'undone') = (${t.undoneAt} is not null)`),
  ],
);

export const chatDocEdits = pgTable(
  'chat_doc_edits',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    messageId: uuid('message_id').notNull(),
    messageRole: chatRole('message_role').notNull().default('assistant'),
    seq: integer('seq').notNull(),
    docItemId: uuid('doc_item_id').notNull(),
    title: text('title').notNull(),
    operationId: uuid('operation_id').notNull(),
    undoOperationId: uuid('undo_operation_id'),
    activityId: uuid('activity_id').notNull(),
    requestedByActorId: uuid('requested_by_actor_id').notNull(),
    state: text('state').notNull().default('applied'),
    undoneAt: timestampTz('undone_at'),
    undoneByActorId: uuid('undone_by_actor_id'),
    restoredCount: integer('restored_count'),
    keptCount: integer('kept_count'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'chat_doc_edits_message_fk',
      columns: [t.workspaceId, t.messageId, t.messageRole],
      foreignColumns: [chatMessages.workspaceId, chatMessages.id, chatMessages.role],
    }).onDelete('cascade'),
    foreignKey({
      name: 'chat_doc_edits_doc_fk',
      columns: [t.workspaceId, t.docItemId],
      foreignColumns: [docs.workspaceId, docs.itemId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'chat_doc_edits_operation_fk',
      columns: [t.workspaceId, t.operationId],
      foreignColumns: [docOperations.workspaceId, docOperations.id],
    }),
    foreignKey({
      name: 'chat_doc_edits_undo_operation_fk',
      columns: [t.workspaceId, t.undoOperationId],
      foreignColumns: [docOperations.workspaceId, docOperations.id],
    }),
    foreignKey({
      name: 'chat_doc_edits_activity_fk',
      columns: [t.workspaceId, t.activityId],
      foreignColumns: [activity.workspaceId, activity.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'chat_doc_edits_requested_by_fk',
      columns: [t.workspaceId, t.requestedByActorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    foreignKey({
      name: 'chat_doc_edits_undone_by_fk',
      columns: [t.workspaceId, t.undoneByActorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    unique('chat_doc_edits_workspace_id_unique').on(t.workspaceId, t.id),
    unique('chat_doc_edits_message_seq_unique').on(t.workspaceId, t.messageId, t.seq),
    unique('chat_doc_edits_operation_unique').on(t.workspaceId, t.operationId),
    unique('chat_doc_edits_undo_operation_unique').on(t.workspaceId, t.undoOperationId),
    index('chat_doc_edits_doc_idx').on(t.workspaceId, t.docItemId),
    check('chat_doc_edits_message_role_check', sql`${t.messageRole} = 'assistant'`),
    check('chat_doc_edits_seq_check', sql`${t.seq} between 1 and ${sql.raw(String(CHAT_EDITS_PER_ANSWER))}`),
    check('chat_doc_edits_title_check', sql`length(${t.title}) between 1 and 500`),
    check('chat_doc_edits_state_check', sql`${t.state} in ('applied', 'undone')`),
    check(
      'chat_doc_edits_undone_check',
      sql`case when ${t.state} = 'undone' then num_nonnulls(${t.undoneAt}, ${t.undoOperationId}, ${t.undoneByActorId}, ${t.restoredCount}, ${t.keptCount}) = 5 else num_nulls(${t.undoneAt}, ${t.undoOperationId}, ${t.undoneByActorId}, ${t.restoredCount}, ${t.keptCount}) = 5 end`,
    ),
    check('chat_doc_edits_counts_check', sql`${t.restoredCount} >= 1 and ${t.keptCount} >= 0`),
  ],
);

const STRUCTURE_ACTION_NODE: Readonly<Record<(typeof CHAT_STRUCTURE_ACTIONS)[number], 'folder' | 'list' | 'doc' | 'space'>> = {
  create_folder: 'folder',
  create_list: 'list',
  move_folder: 'folder',
  move_list: 'list',
  move_doc: 'doc',
  reorder_space: 'space',
};

export const chatStructureActions = pgTable(
  'chat_structure_actions',
  {
    id: primaryId(),
    workspaceId: workspaceId(),
    messageId: uuid('message_id').notNull(),
    messageRole: chatRole('message_role').notNull().default('assistant'),
    seq: integer('seq').notNull(),
    action: text('action').notNull(),
    nodeKind: text('node_kind').notNull(),
    folderId: uuid('folder_id'),
    listId: uuid('list_id'),
    docId: uuid('doc_id'),
    spaceId: uuid('space_id'),
    name: text('name').notNull(),
    before: jsonb('before'),
    after: jsonb('after').notNull(),
    activityId: uuid('activity_id').notNull(),
    requestedByActorId: uuid('requested_by_actor_id').notNull(),
    state: text('state').notNull().default('applied'),
    undoneAt: timestampTz('undone_at'),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      name: 'chat_structure_actions_message_fk',
      columns: [t.workspaceId, t.messageId, t.messageRole],
      foreignColumns: [chatMessages.workspaceId, chatMessages.id, chatMessages.role],
    }).onDelete('cascade'),
    foreignKey({ name: 'chat_structure_actions_folder_fk', columns: [t.workspaceId, t.folderId], foreignColumns: [folders.workspaceId, folders.id] }),
    foreignKey({ name: 'chat_structure_actions_list_fk', columns: [t.workspaceId, t.listId], foreignColumns: [lists.workspaceId, lists.id] }),
    foreignKey({ name: 'chat_structure_actions_space_fk', columns: [t.workspaceId, t.spaceId], foreignColumns: [spaces.workspaceId, spaces.id] }),
    foreignKey({
      name: 'chat_structure_actions_doc_fk',
      columns: [t.workspaceId, t.docId],
      foreignColumns: [docs.workspaceId, docs.itemId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'chat_structure_actions_activity_fk',
      columns: [t.workspaceId, t.activityId],
      foreignColumns: [activity.workspaceId, activity.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'chat_structure_actions_requested_by_fk',
      columns: [t.workspaceId, t.requestedByActorId],
      foreignColumns: [actors.workspaceId, actors.id],
    }),
    unique('chat_structure_actions_workspace_id_unique').on(t.workspaceId, t.id),
    unique('chat_structure_actions_message_seq_unique').on(t.workspaceId, t.messageId, t.seq),
    index('chat_structure_actions_folder_idx').on(t.workspaceId, t.folderId),
    index('chat_structure_actions_list_idx').on(t.workspaceId, t.listId),
    index('chat_structure_actions_doc_idx').on(t.workspaceId, t.docId),
    index('chat_structure_actions_space_idx').on(t.workspaceId, t.spaceId),
    check('chat_structure_actions_message_role_check', sql`${t.messageRole} = 'assistant'`),
    check('chat_structure_actions_seq_check', sql`${t.seq} between 1 and ${sql.raw(String(CHAT_EDITS_PER_ANSWER))}`),
    check('chat_structure_actions_action_check', sql`${t.action} in (${quoted(CHAT_STRUCTURE_ACTIONS)})`),
    check(
      'chat_structure_actions_node_check',
      sql`${t.nodeKind} = case ${t.action} ${sql.raw(
        Object.entries(STRUCTURE_ACTION_NODE)
          .map(([action, kind]) => `when '${action}' then '${kind}'`)
          .join(' '),
      )} end`,
    ),
    check(
      'chat_structure_actions_target_check',
      sql`num_nonnulls(${t.folderId}, ${t.listId}, ${t.docId}, ${t.spaceId}) = 1 and case ${t.nodeKind} when 'folder' then ${t.folderId} is not null when 'list' then ${t.listId} is not null when 'doc' then ${t.docId} is not null when 'space' then ${t.spaceId} is not null else false end`,
    ),
    check(
      'chat_structure_actions_places_check',
      sql`jsonb_typeof(${t.after}) = 'object' and case when ${t.action} in ('create_folder', 'create_list') then ${t.before} is null else ${t.before} is not null and jsonb_typeof(${t.before}) = 'object' end`,
    ),
    check('chat_structure_actions_name_check', sql`length(${t.name}) between 1 and 500`),
    check('chat_structure_actions_state_check', sql`${t.state} in ('applied', 'undone')`),
    check('chat_structure_actions_undone_check', sql`(${t.state} = 'undone') = (${t.undoneAt} is not null)`),
  ],
);
