import { ACTOR_KINDS, CATEGORY_COLORS, DOC_OPERATION_KINDS, STATUS_GROUPS, TASK_PRIORITIES, TASK_TYPES } from '@physalis/contracts';
import { pgEnum } from 'drizzle-orm/pg-core';

export const MEMBER_ROLES = ['owner'] as const;
export const memberRole = pgEnum('member_role', MEMBER_ROLES);

export { ACTOR_KINDS };
export const actorKind = pgEnum('actor_kind', ACTOR_KINDS);

export { STATUS_GROUPS };
export const statusGroup = pgEnum('status_group', STATUS_GROUPS);

export const ITEM_TYPES = ['task', 'doc', 'meeting', 'file', 'chat'] as const;
export const itemType = pgEnum('item_type', ITEM_TYPES);

export { TASK_PRIORITIES };
export const taskPriority = pgEnum('task_priority', TASK_PRIORITIES);

export { TASK_TYPES };
export const taskType = pgEnum('task_type', TASK_TYPES);

export { CATEGORY_COLORS };
export const categoryColor = pgEnum('category_color', CATEGORY_COLORS);

export const FIELD_TYPES = ['text', 'number', 'date', 'dropdown'] as const;
export const fieldType = pgEnum('field_type', FIELD_TYPES);

export const REMINDER_TRIGGER_KINDS = ['before_due', 'at'] as const;
export const reminderTriggerKind = pgEnum('reminder_trigger_kind', REMINDER_TRIGGER_KINDS);

export const REMINDER_STATES = ['scheduled', 'sent', 'recovered', 'failed'] as const;
export const reminderState = pgEnum('reminder_state', REMINDER_STATES);

export const VIEW_KINDS = ['list', 'board'] as const;
export const viewKind = pgEnum('view_kind', VIEW_KINDS);

export const LINK_KINDS = ['blocks', 'related', 'mentions'] as const;
export const linkKind = pgEnum('link_kind', LINK_KINDS);

export const LINK_CATEGORIES = ['manual', 'extracted', 'inferred'] as const;
export const linkCategory = pgEnum('link_category', LINK_CATEGORIES);

export const PLAN_KINDS = ['move', 'archive', 'bulk_update'] as const;
export const planKind = pgEnum('plan_kind', PLAN_KINDS);

export const PLAN_STATES = ['pending', 'applied', 'rejected', 'expired', 'conflict', 'failed'] as const;
export const planState = pgEnum('plan_state', PLAN_STATES);

export { DOC_OPERATION_KINDS };
export const docOperationKind = pgEnum('doc_operation_kind', DOC_OPERATION_KINDS);

export const FILE_STATES = ['pending', 'available', 'deleted'] as const;
export const fileState = pgEnum('file_state', FILE_STATES);

export const IMPORT_NOTE_KINDS = ['doc', 'task'] as const;
export const importNoteKind = pgEnum('import_note_kind', IMPORT_NOTE_KINDS);

export const IMPORT_NOTE_STATUSES = ['imported', 'failed'] as const;
export const importNoteStatus = pgEnum('import_note_status', IMPORT_NOTE_STATUSES);

export const AI_POLICIES = ['allowed', 'local_only'] as const;
export const aiPolicy = pgEnum('ai_policy', AI_POLICIES);

export const IDENTITY_PROVIDERS = ['google'] as const;
export const identityProvider = pgEnum('identity_provider', IDENTITY_PROVIDERS);

export const THROTTLE_SCOPES = ['login', 'password_change', 'bootstrap'] as const;
export const throttleScope = pgEnum('throttle_scope', THROTTLE_SCOPES);

export const PROJECTION_KINDS = ['chunks', 'links'] as const;
export const projectionKind = pgEnum('projection_kind', PROJECTION_KINDS);

export const EMBEDDING_METRICS = ['cosine', 'l2', 'inner_product'] as const;
export const embeddingMetric = pgEnum('embedding_metric', EMBEDDING_METRICS);

export const AI_USAGE_STATES = ['reserved', 'settled', 'released'] as const;
export const aiUsageState = pgEnum('ai_usage_state', AI_USAGE_STATES);

export const CHAT_ROLES = ['user', 'assistant'] as const;
export const chatRole = pgEnum('chat_role', CHAT_ROLES);

export const CHAT_MESSAGE_STATUSES = ['streaming', 'done', 'stopped', 'failed'] as const;
export const chatMessageStatus = pgEnum('chat_message_status', CHAT_MESSAGE_STATUSES);

export const CHAT_RATING_VALUES = ['up', 'down'] as const;
export const chatRatingValue = pgEnum('chat_rating_value', CHAT_RATING_VALUES);

export const CHAT_FEEDBACK_REASONS = ['not_found', 'wrong_source', 'missing_context', 'wrong_reasoning', 'outdated', 'other'] as const;
export const chatFeedbackReason = pgEnum('chat_feedback_reason', CHAT_FEEDBACK_REASONS);

export const GOLDEN_CAUSES = ['search', 'ranking', 'context', 'reasoning', 'outdated', 'other'] as const;
export const goldenCause = pgEnum('golden_cause', GOLDEN_CAUSES);

export const GOLDEN_REVIEW_STATES = ['pending', 'accepted', 'rejected'] as const;
export const goldenReviewState = pgEnum('golden_review_state', GOLDEN_REVIEW_STATES);

export const EVAL_RUN_KINDS = ['retrieval', 'answers'] as const;
export const evalRunKind = pgEnum('eval_run_kind', EVAL_RUN_KINDS);

export const EVAL_RUN_STATUSES = ['running', 'completed', 'failed'] as const;
export const evalRunStatus = pgEnum('eval_run_status', EVAL_RUN_STATUSES);
