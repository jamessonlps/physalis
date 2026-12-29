import type {
  Actor,
  GithubCredentialView,
  PullRequestState,
  PullRequestSync,
  ChatContextItem,
  ChatFailure,
  ChatMessageData,
  ChatSelection,
  ConnectionScope,
  PeriodWriteTotal,
  ChecklistItem,
  CustomFieldData,
  AttachmentStatus,
  CustomFieldDef,
  HierarchyTarget,
  SessionTarget,
  ItemSource,
  ObsidianImport,
  MutationPlan,
  Priority,
  Recurrence,
  ReminderState,
  SavedView,
  ReminderTrigger,
  Status,
  Tag,
  TaskPatch,
  TaskType,
} from '@physalis/ui';

import type { ListView, RecentItem, Simulation } from '../../hook-types';

export interface SpaceRecord {
  id: string;
  name: string;
}

export interface FolderRecord {
  id: string;
  name: string;
  spaceId: string;
  parentFolderId: string | null;
}

export interface ListRecord {
  id: string;
  name: string;
  spaceId: string;
  folderId: string | null;
  statuses: Status[];
}

export interface TaskRecord {
  id: string;
  ref: string;
  listId: string;
  parentId: string | null;
  title: string;
  descriptionMd: string;
  statusId: string;
  priority: Priority;
  type: TaskType;
  startDate: string | null;
  dueDate: string | null;
  estimateMinutes: number | null;
  assigneeId: string | null;
  position: number;
  revision: number;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
  archived: boolean;
  archivedAt: string | null;
  archivedBy: string | null;
  tagIds: string[];
  fieldValues: Record<string, CustomFieldData>;
  recurrence: Recurrence | null;
  favorite: boolean;
}

export type TaskField =
  | 'title'
  | 'descriptionMd'
  | 'statusId'
  | 'priority'
  | 'type'
  | 'startDate'
  | 'dueDate'
  | 'estimateMinutes'
  | 'assigneeId'
  | 'position';

export type FieldValue = string | number | null;

export interface FieldChange {
  field: TaskField;
  before: FieldValue;
  after: FieldValue;
}

export type ActivityKind = 'created' | 'updated' | 'subtask-created' | 'undone' | 'archived' | 'content';

export interface ActivityRecord {
  id: string;
  taskId: string;
  actorId: string;
  at: string;
  kind: ActivityKind;
  changes: FieldChange[];
  sessionId: string | null;
  relatedTaskId: string | null;
  note?: { action: string; to: string | null };
}

export interface ChecklistRecord {
  id: string;
  taskId: string;
  title: string;
  items: ChecklistItem[];
}

export interface CommentRecord {
  id: string;
  taskId: string;
  authorId: string;
  at: string;
  bodyMd: string;
  editedAt: string | null;
  sessionId: string | null;
}

export interface ReminderRecord {
  id: string;
  taskId: string;
  trigger: ReminderTrigger;
  state: ReminderState;
  sentAt: string | null;
  error: string | null;
  firedFor: string | null;
}

export interface NotificationRecord {
  id: string;
  taskId: string;
  fireAt: string;
  sentAt: string;
  recovered: boolean;
  read: boolean;
}

export interface SessionRecord {
  id: string;
  name: string;
  connectionId: string;
  agentId: string;
  authorizedBy: string;
  state: 'open' | 'closed';
  startedAt: string;
  lastWriteAt: string;
  endedAt: string | null;
  undone: boolean;
  writes?: PeriodWriteTotal[];
}

export interface CreatedContainer {
  kind: 'space' | 'folder' | 'list';
  id: string;
  sessionId: string;
  at: string;
}

export interface TokenRecord {
  id: string;
  name: string;
  agentId: string;
  createdBy: string;
  scopes: ConnectionScope[];
  places: SessionTarget[];
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}

export interface AccountRecord {
  name: string;
  email: string;
  password: string;
  workspace: string;
  timeZone: string;
}

export interface DocRecord {
  id: string;
  title: string;
  location: HierarchyTarget;
  position: number;
  contentMd: string;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
  editors: { actorId: string; since: string }[];
  source: ItemSource | null;
  tagIds: string[];
}

export interface ArchivedDocRecord {
  doc: DocRecord;
  archivedAt: string;
  archivedBy: string;
}

export interface TrashedDocRecord {
  doc: DocRecord;
  deletedAt: string;
  deletedBy: string;
  archived: { archivedAt: string; archivedBy: string } | null;
}

export interface AttachmentRecord {
  id: string;
  owner: { kind: 'task' | 'doc'; id: string };
  name: string;
  mime: string;
  sizeBytes: number;
  status: AttachmentStatus;
  progress: number;
  error: string | null;
  uploadedBy: string;
  at: string;
  previewUrl: string | null;
}

export interface LinkRecord {
  id: string;
  type: 'blocks' | 'related';
  fromId: string;
  toId: string;
}

export interface PullRequestRecord {
  id: string;
  taskId: string;
  owner: string;
  repo: string;
  number: number;
  title: string | null;
  state: PullRequestState | null;
  authorLogin: string | null;
  sync: PullRequestSync;
  checkedAt: string | null;
  at: string;
}

export interface GithubRecord {
  credential: GithubCredentialView;
  secretsKeyMissing: boolean;
}

export interface DocLinkRecord {
  id: string;
  taskId: string;
  docId: string;
  authorId: string;
  at: string;
}

export interface ScheduledEdit {
  taskId: string;
  actorId: string;
  changes: Partial<Pick<TaskRecord, 'title' | 'statusId' | 'priority' | 'descriptionMd' | 'dueDate'>>;
}

export type PlanPayload =
  | { kind: 'move'; taskId: string; toListId: string; statusMap: Record<string, string> }
  | { kind: 'archive'; taskId: string }
  | { kind: 'update'; taskId: string; patch: TaskPatch };

export interface PlanRecord {
  plan: MutationPlan;
  payloads: Record<string, PlanPayload>;
}

export interface AppState {
  currentActorId: string;
  actors: Record<string, Actor>;
  spaces: SpaceRecord[];
  folders: FolderRecord[];
  lists: ListRecord[];
  tasks: Record<string, TaskRecord>;
  activity: ActivityRecord[];
  sessions: SessionRecord[];
  bannerSessionId: string | null;
  sessionHidden: boolean;
  createdContainers: CreatedContainer[];
  tokens: TokenRecord[];
  account: AccountRecord;
  failedSignIns: number;
  recent: RecentItem[];
  listPages: Record<string, number>;
  scheduledEdits: ScheduledEdit[];
  savedViews: Record<string, SavedView[]>;
  viewDrafts: Record<string, ListView>;
  plans: PlanRecord[];
  tags: Tag[];
  fieldDefs: CustomFieldDef[];
  checklists: ChecklistRecord[];
  comments: CommentRecord[];
  reminders: ReminderRecord[];
  notifications: NotificationRecord[];
  favoriteListIds: string[];
  docs: DocRecord[];
  archivedDocs: ArchivedDocRecord[];
  trashedDocs: TrashedDocRecord[];
  attachments: AttachmentRecord[];
  links: LinkRecord[];
  docLinks: DocLinkRecord[];
  pullRequests: PullRequestRecord[];
  github: GithubRecord;
  obsidianImport: ObsidianImport | null;
  simulation: Simulation;
  today: string;
  now: string;
  nextRef: number;
  nextId: number;
}

export interface StoredConversation {
  id: string;
  title: string;
  updatedAt: string;
  messages: ChatMessageData[];
}

export interface ChatStoreState {
  conversations: StoredConversation[];
  selection: ChatSelection;
  context: ChatContextItem[];
  failures: Record<string, ChatFailure>;
  lastOpened: string;
  nextId: number;
}
