import './zod-runtime.ts';
import { z } from 'zod';

export const UserId = z.uuid().brand<'UserId'>();
export type UserId = z.infer<typeof UserId>;

export const WorkspaceId = z.uuid().brand<'WorkspaceId'>();
export type WorkspaceId = z.infer<typeof WorkspaceId>;

export const ActorId = z.uuid().brand<'ActorId'>();
export type ActorId = z.infer<typeof ActorId>;

export const SpaceId = z.uuid().brand<'SpaceId'>();
export type SpaceId = z.infer<typeof SpaceId>;

export const FolderId = z.uuid().brand<'FolderId'>();
export type FolderId = z.infer<typeof FolderId>;

export const ListId = z.uuid().brand<'ListId'>();
export type ListId = z.infer<typeof ListId>;

export const StatusId = z.uuid().brand<'StatusId'>();
export type StatusId = z.infer<typeof StatusId>;

export const TaskId = z.uuid().brand<'TaskId'>();
export type TaskId = z.infer<typeof TaskId>;

export const DocId = z.uuid().brand<'DocId'>();
export type DocId = z.infer<typeof DocId>;
export const DocOperationId = z.uuid().brand<'DocOperationId'>();
export type DocOperationId = z.infer<typeof DocOperationId>;

export const TagId = z.uuid().brand<'TagId'>();
export type TagId = z.infer<typeof TagId>;

export const FieldId = z.uuid().brand<'FieldId'>();
export type FieldId = z.infer<typeof FieldId>;

export const FieldOptionId = z.uuid().brand<'FieldOptionId'>();
export type FieldOptionId = z.infer<typeof FieldOptionId>;

export const LinkId = z.uuid().brand<'LinkId'>();
export type LinkId = z.infer<typeof LinkId>;

export const PullRequestId = z.uuid().brand<'PullRequestId'>();
export type PullRequestId = z.infer<typeof PullRequestId>;
export const ViewId = z.uuid().brand<'ViewId'>();
export type ViewId = z.infer<typeof ViewId>;

export const ReminderId = z.uuid().brand<'ReminderId'>();
export type ReminderId = z.infer<typeof ReminderId>;

export const NotificationId = z.uuid().brand<'NotificationId'>();
export type NotificationId = z.infer<typeof NotificationId>;

export const CommentId = z.uuid().brand<'CommentId'>();
export type CommentId = z.infer<typeof CommentId>;

export const FileId = z.uuid().brand<'FileId'>();
export type FileId = z.infer<typeof FileId>;

export const AttachmentId = z.uuid().brand<'AttachmentId'>();
export type AttachmentId = z.infer<typeof AttachmentId>;

export const ChecklistId = z.uuid().brand<'ChecklistId'>();
export type ChecklistId = z.infer<typeof ChecklistId>;

export const ChecklistItemId = z.uuid().brand<'ChecklistItemId'>();
export type ChecklistItemId = z.infer<typeof ChecklistItemId>;

export const ActivityId = z.uuid().brand<'ActivityId'>();
export type ActivityId = z.infer<typeof ActivityId>;

export const ConnectionId = z.uuid().brand<'ConnectionId'>();
export type ConnectionId = z.infer<typeof ConnectionId>;

export const AgentSessionId = z.uuid().brand<'AgentSessionId'>();
export type AgentSessionId = z.infer<typeof AgentSessionId>;

export const TASK_REF_PREFIX = 'TASK';
export const TASK_REF_PATTERN = /^TASK-[1-9][0-9]*$/;

export const TaskRef = z
  .string()
  .regex(TASK_REF_PATTERN)
  .pipe(z.templateLiteral([TASK_REF_PREFIX, '-', z.number()]));
export type TaskRef = z.infer<typeof TaskRef>;

const UUID_SOURCE = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff';

export const TaskIdOrRef = z.string().regex(new RegExp(`^(?:${UUID_SOURCE}|TASK-[1-9][0-9]*)$`));
export type TaskIdOrRef = z.infer<typeof TaskIdOrRef>;

export const DOC_REF_PREFIX = 'DOC';
export const DOC_REF_PATTERN = /^DOC-[1-9][0-9]*$/;

export const DocRef = z
  .string()
  .regex(DOC_REF_PATTERN)
  .pipe(z.templateLiteral([DOC_REF_PREFIX, '-', z.number()]));
export type DocRef = z.infer<typeof DocRef>;

export const DocIdOrRef = z.string().regex(new RegExp(`^(?:${UUID_SOURCE}|DOC-[1-9][0-9]*)$`));
export type DocIdOrRef = z.infer<typeof DocIdOrRef>;

export const ItemIdOrRef = z.string().regex(new RegExp(`^(?:${UUID_SOURCE}|(?:TASK|DOC)-[1-9][0-9]*)$`));
export type ItemIdOrRef = z.infer<typeof ItemIdOrRef>;

export const FILE_REF_PREFIX = 'FILE';
export const FILE_REF_PATTERN = /^FILE-[1-9][0-9]*$/;

export const FileRef = z
  .string()
  .regex(FILE_REF_PATTERN)
  .pipe(z.templateLiteral([FILE_REF_PREFIX, '-', z.number()]));
export type FileRef = z.infer<typeof FileRef>;

export const FileIdOrRef = z.string().regex(new RegExp(`^(?:${UUID_SOURCE}|FILE-[1-9][0-9]*)$`));
export type FileIdOrRef = z.infer<typeof FileIdOrRef>;
