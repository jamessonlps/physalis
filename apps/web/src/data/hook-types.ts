import type {
  Actor,
  AuthorizeAppInput,
  AuthorizeAppRequest,
  GithubCredentialView,
  TaskPullRequestRow,
  DocVersionCompareMode,
  DocVersionDetail,
  DocVersionEntry,
  ItemLinkTarget,
  ItemReferenceRow,
  MentionOption,
  AgentSession,
  AgentSessionChange,
  AgentSessionTotals,
  ArchivedDocItem,
  ArchivedItem,
  TrashItem,
  Attachment,
  AiModelRefItem,
  BrainAbilityGroup,
  BrainAbilityItem,
  AiModelSlotItem,
  AiProviderItem,
  AiSpacePolicyItem,
  BackupDestinationInput,
  BackupFormField,
  BackupOverview,
  FolderBrowserState,
  BulkChange,
  CategoryColor,
  ChatContextItem,
  ChatConversation,
  ChatConversationSummary,
  ChatFailure,
  ChatFeedback,
  ChatPageLoadState,
  ChatProvider,
  GoldenCandidateItem,
  GoldenDecision,
  GoldenReviewState,
  ChatSelection,
  ChatUsage,
  ChecklistChange,
  CommandPaletteDoc,
  CommandPaletteRecent,
  Comment,
  CommandPaletteTask,
  CustomFieldData,
  CustomFieldDef,
  CustomFieldDraft,
  CustomFieldUsage,
  DependencyChange,
  DocDetail,
  DocScreenEditor,
  DocSummary,
  FavoriteItem,
  FilterAi,
  HierarchyMoveRequest,
  HierarchyTarget,
  ListOption,
  ListPagination,
  ListViewOptions,
  Connection,
  MoveDestination,
  MoveRequest,
  MutationPlan,
  ConnectionEdit,
  NewConnectionInput,
  NewTagInput,
  NotificationItem,
  ObsidianImport,
  ParentCandidate,
  PathSegment,
  Priority,
  PriorityGroup,
  PrototypeSimulation,
  Recurrence,
  RefOption,
  Reminder,
  ReminderTrigger,
  RevisionConflict,
  SavedView,
  ScreenState,
  SearchFilters,
  SearchItem,
  SpaceNode,
  Status,
  StatusEditorOptions,
  Tag,
  TagUsage,
  TaskAi,
  TaskBucket,
  TaskDetail,
  TaskLinkTarget,
  TaskPatch,
  TaskSummary,
  UndoImportItem,
  ViewKind,
} from '@physalis/ui';
import type { ChatHere, Locale } from '@physalis/contracts';

import type { FirstAccessRequest, ProfileRequest } from '../api/endpoints/account';
import type { FirstAccessFailure, PasswordChangeFailure, ProfileFailure } from '../api/presenters/account';
import type { AiSettingsResult } from '../api/workflows/ai';
import type { LocalOnlySpacesState } from '../api/mappers/ai';
import type { StructureMoveResult } from '../api/workflows/structure-move';
import type { ArchiveResult, RestoreResult } from '../api/endpoints/archive';
import type { DeleteResult, PurgeResult, RestoreFromTrashResult } from '../api/endpoints/trash';
import type { RestoreDocResult } from '../api/endpoints/archived-docs';
import type { ArchiveDocResult, DeleteDocResult, PurgeDocResult, RestoreDocFromTrashResult } from '../api/endpoints/doc-trash';
import type { DocVersionRestoreOutcome } from '../api/workflows/doc-versions';
import type { DocLinkResult } from '../api/presenters/item-references';
import type { GithubCredentialResult, PullRequestLinkResult, PullRequestUnlinkResult } from '../api/presenters/github';
import type { OauthDecisionResult } from '../api/workflows/oauth-authorize';
import type { ChecklistOutcome } from '../api/workflows/checklists';
import type { WriteFailure } from '../api/core/errors';
import type { MoveItem, MoveResult as OrganizeMoveResult, MoveUndoStep, ReparentResult, UndoMoveResult } from '../api/endpoints/organize';
import type { MoveSelection } from '../api/mappers/organize';
import type { PlanDecisionResult } from '../api/endpoints/plans';
import type { ReminderAddResult } from '../api/presenters/reminders';
import type { SignInFailure } from '../api/presenters/session';
import type { ViewCreateResult, ViewWriteResult } from '../api/mappers/views';
import type { BulkResult, BulkUndoResult, BulkUndoStep } from '../api/endpoints/bulk';
import type { MyWorkData } from '../api/mappers/my-work';

export interface LinkCandidates {
  items: TaskLinkTarget[];
  loading: boolean;
  error: boolean;
  hasMore: boolean;
}

export interface ReferencesData {
  items: ItemReferenceRow[];
  total: number;
  hasMore: boolean;
  loadingMore: boolean;
  loadMore: () => void;
  titles: Record<string, string>;
}

export interface MentionCandidates {
  options: MentionOption[];
  targets: ItemLinkTarget[];
  loading: boolean;
  error: boolean;
  retry: () => void;
}

export interface TaskDocActions {
  link: (docRef: string) => Promise<DocLinkResult>;
  unlink: (linkId: string) => Promise<DocLinkResult>;
}

export interface DocReferenceActions {
  linkTask: (taskRef: string) => Promise<DocLinkResult>;
  unlinkTask: (taskRef: string, linkId: string) => Promise<DocLinkResult>;
}

export interface TaskPullRequestActions {
  link: (text: string) => Promise<PullRequestLinkResult>;
  unlink: (pullRequestId: string) => Promise<PullRequestUnlinkResult>;
}

export interface GithubSettingsData {
  credential: GithubCredentialView;
  secretsKeyMissing: boolean;
}

export interface OauthDecisionActions {
  approve: (input: AuthorizeAppInput) => Promise<OauthDecisionResult>;
  deny: () => Promise<OauthDecisionResult>;
}

export interface GithubSettingsActions {
  save: (token: string) => Promise<GithubCredentialResult>;
  remove: () => Promise<GithubCredentialResult>;
}

export interface StatusGroupView {
  status: Status;
  tasks: TaskSummary[];
}

export interface ListPage {
  tasks: TaskSummary[];
  groups: StatusGroupView[];
  priorityGroups: PriorityGroup[];
  loaded: number;
  total: number;
}

export type HierarchyKind = 'space' | 'folder' | 'list';

export type RecentItem = { kind: 'task'; ref: string; title: string; status: Status; location: string } | { kind: 'list'; id: string };

export type ListView = ListViewOptions;

export type Simulation = PrototypeSimulation;

export interface CreateTaskInput {
  listId: string;
  title: string;
  statusId?: string;
  priority?: Priority;
  parentId?: string;
  dueDate?: string | null;
  descriptionMd?: string;
}

export type QueryResult<T> =
  | { status: 'pending'; data: undefined; error: null }
  | { status: 'error'; data: undefined; error: Error }
  | { status: 'success'; data: T; error: null };

export interface ListInfo {
  id: string;
  name: string;
  favorite: boolean;
  path: PathSegment[];
  statuses: Status[];
  openCount: number;
}

export interface ListViews {
  views: SavedView[];
  active: SavedView;
  options: ListViewOptions;
  dirty: boolean;
  change: (patch: Partial<ListViewOptions>) => void;
  save: () => Promise<ViewWriteResult>;
  discard: () => void;
  saveAsNew: (name: string) => Promise<ViewCreateResult>;
  create: (kind: ViewKind, name: string) => Promise<ViewCreateResult>;
  rename: (viewId: string, name: string) => Promise<ViewWriteResult>;
  duplicate: (viewId: string) => Promise<ViewCreateResult>;
  remove: (viewId: string) => Promise<ViewWriteResult>;
}

export interface TaskView {
  listId: string;
  detail: TaskDetail;
  path: PathSegment[];
  statuses: Status[];
}

export interface MoreItems {
  hasMore: boolean;
  loading: boolean;
  failed: boolean;
  load: () => void;
}

export interface SessionPeriods {
  periods: AgentSession[];
  more: MoreItems;
}

export interface SessionDetail {
  session: AgentSession;
  changes: AgentSessionChange[];
  undoItems: UndoImportItem[];
  undone: boolean;
  undoAvailable?: boolean;
  moreChanges?: MoreItems;
  totals?: AgentSessionTotals;
}

export interface PaletteSearch {
  tasks: CommandPaletteTask[];
  docs: CommandPaletteDoc[];
  degraded: boolean;
  loading: boolean;
  error: boolean;
  retry?: () => void;
}

export interface SearchData {
  hits: SearchItem[];
  degraded: boolean;
  restarted: number;
  more?: MoreItems;
}

export interface NotificationsData {
  items: NotificationItem[];
  more?: MoreItems;
}

export interface ArchivedData {
  items: ArchivedItem[];
  total: number;
  more?: MoreItems;
}

export interface TrashData {
  items: TrashItem[];
}

export interface ArchivedDocsData {
  items: ArchivedDocItem[];
  total: number;
  more?: MoreItems;
}

export interface ParentCandidatesData {
  items: ParentCandidate[];
  loading: boolean;
  more?: MoreItems;
}

export type WriteFailureResult = { ok: false } & WriteFailure;

export type MutationResult =
  | { ok: true; spawnedRef?: string; revision?: number }
  | { ok: false; reason: 'conflict'; conflict: RevisionConflict; revision: number }
  | { ok: false; reason: 'archived' }
  | (WriteFailureResult & { savedRevision?: number; failedPart?: 'tags' | 'fields' | 'recurrence' });

export type MoveResult = MutationResult | { ok: false; reason: 'order' };

export type CreateTaskResult = { ok: true; ref: string } | WriteFailureResult;

export type CreateNodeResult = { ok: true; id: string } | WriteFailureResult;

export type WriteResult = { ok: true } | WriteFailureResult;

export type NameTakenResult = { ok: false; reason: 'name-taken' };

export type CreateTagResult = { ok: true; id: string } | NameTakenResult | WriteFailureResult;

export type TagWriteResult = WriteResult | NameTakenResult;

export type NativeNameResult = { ok: false; reason: 'native-name' };

export type OptionsChangedResult = { ok: false; reason: 'options-changed' };

export type FieldFailureResult = NameTakenResult | NativeNameResult | OptionsChangedResult;

export type CreateFieldResult = { ok: true; id: string } | FieldFailureResult | WriteFailureResult;

export type FieldWriteResult = { ok: true } | FieldFailureResult | WriteFailureResult;

export type CreateConnectionResult =
  | { ok: true; token: Connection; secret: string }
  | { ok: false; reason: 'invalid' | 'place-missing' }
  | { ok: false; reason: 'secret-lost'; token: Connection }
  | WriteFailureResult;

export type ConnectionEditResult = { ok: true } | { ok: false; reason: 'invalid' | 'place-missing' } | WriteFailureResult;

export type UndoResult =
  | { ok: true; changed: number; kept: number; docTextSoon: boolean }
  | WriteFailureResult;

export interface DocsView {
  docs: DocSummary[];
  location: PathSegment[];
}

export type SignInResult = { kind: 'ok'; userName: string } | SignInFailure;

export interface AuthActions {
  signIn: (credentials: { email: string; password: string }) => Promise<SignInResult>;
  signOut: () => Promise<'ok' | 'unavailable'>;
}

export type BackupSaveResult =
  | { ok: true }
  | { ok: false; reason: 'service-unavailable' }
  | { ok: false; reason: 'not-a-folder' }
  | { ok: false; reason: 'invalid'; issues: { field: BackupFormField; code: string }[] }
  | WriteFailureResult;

export interface BackupActions {
  saveDestination: (input: BackupDestinationInput) => Promise<BackupSaveResult>;
  requestValidation: () => Promise<WriteResult>;
}

export interface BackupFolderBrowser {
  state: FolderBrowserState;
  browse: (path: string) => void;
}

export interface AiSettingsData {
  providers: AiProviderItem[];
  spaces: AiSpacePolicyItem[];
  mode: 'auto' | 'fake';
  secretsKeyMissing: boolean;
  appModels: { cloud: AiModelSlotItem; local: AiModelSlotItem };
  brainAbilities: BrainAbilityItem[];
}

export interface AiSettingsActions {
  setLocalOnly: (spaceId: string, localOnly: boolean) => Promise<WriteResult>;
  saveCredential: (providerId: string, secret: string) => Promise<AiSettingsResult>;
  removeCredential: (providerId: string) => Promise<AiSettingsResult>;
  saveAppModels: (models: { cloud: AiModelRefItem | null; local: AiModelRefItem | null }) => Promise<AiSettingsResult>;
  setBrainAbility: (group: BrainAbilityGroup, enabled: boolean) => Promise<AiSettingsResult>;
}

export interface GoldenReviewData {
  items: GoldenCandidateItem[];
  pendingCount: number;
  more?: MoreItems;
}

export type GoldenDecideResult = { ok: true } | { ok: false; reason: 'decided' | 'not-found' } | { ok: false; reason: 'failed'; traceId: string | null };

export interface GoldenReviewActions {
  decide: (candidateId: string, decision: GoldenDecision) => Promise<GoldenDecideResult>;
}

export interface TaskMutations {
  update: (taskId: string, patch: TaskPatch, expectedRevision: number) => Promise<MutationResult>;
  reorder: (taskId: string, neighbors: { beforeId: string | null; afterId: string | null }, expectedRevision: number) => Promise<MoveResult>;
  move: (
    taskId: string,
    statusId: string,
    neighbors: { beforeId: string | null; afterId: string | null } | null,
    expectedRevision: number,
  ) => Promise<MoveResult>;
  create: (input: CreateTaskInput) => Promise<CreateTaskResult>;
  scheduleAgentEdit: (taskId: string) => void;
}

export interface SessionMutations {
  hide: () => void;
  undo: (sessionId: string) => Promise<UndoResult>;
  previewUndo: (sessionId: string) => Promise<WriteResult>;
}

export type ProfileSaveResult = { ok: true } | ({ ok: false } & ProfileFailure);

export type PasswordChangeResult = 'ok' | PasswordChangeFailure;

export type OnboardingResult = { kind: 'ok' } | FirstAccessFailure;

export interface AppMutations {
  createNode: (kind: HierarchyKind, parent: { kind: HierarchyKind; id: string } | null, name: string) => Promise<CreateNodeResult>;
  renameNode: (kind: HierarchyKind, id: string, name: string) => Promise<WriteResult>;
  moveNode: (request: HierarchyMoveRequest) => Promise<StructureMoveResult>;
  createConnection: (input: NewConnectionInput) => Promise<CreateConnectionResult>;
  updateConnection: (connectionId: string, edit: ConnectionEdit) => Promise<ConnectionEditResult>;
  revokeConnection: (connectionId: string) => Promise<WriteResult>;
  saveProfile: (profile: ProfileRequest) => Promise<ProfileSaveResult>;
  changePassword: (currentPassword: string, nextPassword: string) => Promise<PasswordChangeResult>;
  completeOnboarding: (input: FirstAccessRequest) => Promise<OnboardingResult>;
  pushRecent: (item: RecentItem) => void;
  forgetRecent: (ref: string) => void;
}

export interface ContentMutations {
  createTag: (input: NewTagInput) => Promise<CreateTagResult>;
  renameTag: (tagId: string, name: string) => Promise<TagWriteResult>;
  setTagColor: (tagId: string, color: CategoryColor) => Promise<TagWriteResult>;
  deleteTag: (tagId: string) => Promise<WriteResult>;
  setTaskTags: (taskId: string, tagIds: string[]) => Promise<WriteResult>;
  setTaskField: (taskId: string, fieldId: string, value: CustomFieldData) => Promise<WriteResult>;
  setRecurrence: (taskId: string, recurrence: Recurrence | null) => Promise<WriteResult>;
  createField: (draft: CustomFieldDraft) => Promise<CreateFieldResult>;
  updateField: (fieldId: string, draft: CustomFieldDraft) => Promise<FieldWriteResult>;
  deleteField: (fieldId: string) => Promise<FieldWriteResult>;
  applyChecklist: (taskId: string, change: ChecklistChange) => Promise<ChecklistOutcome>;
}

export interface FavoriteActions {
  setTask: (taskId: string, favorite: boolean) => Promise<WriteResult>;
  setList: (listId: string, favorite: boolean) => Promise<WriteResult>;
}

export interface CommentActions {
  add: (markdown: string) => Promise<WriteResult>;
  edit: (commentId: string, markdown: string) => Promise<WriteResult>;
  remove: (commentId: string) => Promise<WriteResult>;
}

export type { ReminderAddResult };

export interface ReminderActions {
  add: (trigger: ReminderTrigger) => Promise<ReminderAddResult>;
  remove: (reminderId: string) => Promise<WriteResult>;
  retry: (reminderId: string) => Promise<WriteResult>;
}

export interface NotificationActions {
  markRead: (id: string) => Promise<WriteResult>;
  markAllRead: () => Promise<WriteResult>;
  markTaskRead: (taskRef: string) => Promise<WriteResult>;
}

export interface TrashMutations {
  delete: (taskId: string, expectedRevision: number) => Promise<DeleteResult>;
  restore: (taskId: string) => Promise<RestoreFromTrashResult>;
  purge: (taskId: string) => Promise<PurgeResult>;
  restoreDoc: (ref: string) => Promise<RestoreDocFromTrashResult>;
  purgeDoc: (ref: string) => Promise<PurgeDocResult>;
}

export interface OrganizeMutations {
  bulkChange: (items: { id: string; revision: number }[], change: BulkChange) => Promise<BulkResult>;
  undoBulkChange: (steps: BulkUndoStep[]) => Promise<BulkUndoResult>;
  archive: (items: { id: string; revision: number }[]) => Promise<ArchiveResult>;
  restore: (ids: string[]) => Promise<RestoreResult>;
  move: (items: MoveItem[], request: MoveRequest) => Promise<OrganizeMoveResult>;
  undoMove: (steps: MoveUndoStep[]) => Promise<UndoMoveResult>;
  setParent: (task: { id: string; ref: string }, parentRef: string | null, expectedRevision: number) => Promise<ReparentResult>;
  approvePlan: (planId: string) => Promise<PlanDecisionResult>;
  rejectPlan: (planId: string) => Promise<PlanDecisionResult>;
}

export interface ChatData {
  state: ScreenState;
  conversation: ChatConversation;
  history: { state: ScreenState; items: ChatConversationSummary[]; reload: () => void; hasMore: boolean; moreState: ChatPageLoadState; loadMore: () => void };
  earlier: { has: boolean; state: ChatPageLoadState; load: () => void };
  providers: ChatProvider[];
  selection: ChatSelection;
  context: ChatContextItem[];
  failure: ChatFailure | null;
  reload: () => void;
}

export interface ChatContextOptionsData {
  items: ChatContextItem[];
  loading: boolean;
  error: boolean;
  retry: () => void;
}

export type ChatRateResult = { ok: true } | { ok: false; reason: 'reviewed' | 'failed' };

export interface ChatActions {
  send: (conversationId: string | null, text: string, here?: ChatHere | null) => Promise<string | null>;
  retry: (conversationId: string | null, onStarted?: (conversationId: string) => void, here?: ChatHere | null) => Promise<WriteResult>;
  stop: (conversationId: string) => Promise<WriteResult>;
  rename: (id: string, title: string) => Promise<WriteResult>;
  remove: (id: string) => Promise<WriteResult>;
  rate: (conversationId: string, messageId: string, feedback: ChatFeedback | null) => Promise<ChatRateResult>;
  select: (selection: ChatSelection) => void;
  addContext: (item: ChatContextItem) => void;
  removeContext: (item: ChatContextItem) => void;
  attachFiles: (conversationId: string | null, files: File[]) => Promise<string | null>;
  rememberOpened: (id: string) => void;
  rememberClosed: () => void;
  reset: () => void;
  undoEdit: (conversationId: string, messageId: string, editId: string) => Promise<UndoEditResult>;
  undoDocAction: (conversationId: string, messageId: string, actionId: string) => Promise<UndoEditResult>;
  undoDocEdit: (conversationId: string, messageId: string, editId: string) => Promise<UndoDocEditResult>;
  undoStructureAction: (conversationId: string, messageId: string, actionId: string) => Promise<UndoEditResult>;
  exportConversation: (conversationId: string) => void;
}

export type UndoDocEditResult =
  | { ok: true; notice: null }
  | { ok: false; reason: 'changed-after' | 'not-applied' | 'already-undone' | 'not-found' }
  | { ok: false; reason: 'failed'; traceId: string | null };

export type UndoEditResult =
  | { ok: true; notice: string | null }
  | { ok: false; reason: 'changed-after' }
  | { ok: false; reason: 'not-found' }
  | { ok: false; reason: 'failed'; traceId: string | null };

export interface ChatUsageData {
  usage: ChatUsage | null;
  loading: boolean;
  error: boolean;
  load: () => void;
}

export type ProposalResult =
  | { ok: true }
  | { ok: false; reason: 'decided' }
  | { ok: false; reason: 'file-unavailable' }
  | { ok: false; reason: 'not-found' }
  | { ok: false; reason: 'failed'; traceId: string | null };

export interface ChatProposalActions {
  accept: (conversationId: string, messageId: string, proposalId: string, input: { listId: string; taskIndexes: number[] }) => Promise<ProposalResult>;
  discard: (conversationId: string, messageId: string, proposalId: string) => Promise<ProposalResult>;
}

export interface DocActions {
  create: (parent: HierarchyTarget, initial?: { title: string; contentMd: string }) => Promise<CreateNodeResult>;
  rename: (docId: string, title: string) => Promise<WriteResult>;
  restore: (ref: string) => Promise<RestoreDocResult>;
  archive: (ref: string) => Promise<ArchiveDocResult>;
  delete: (ref: string) => Promise<DeleteDocResult>;
}

export interface DocVersionsData {
  entries: DocVersionEntry[];
  current: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  loadMore: () => void;
}

export interface DocVersionRestoreInput {
  versionId: string;
  baseVersionId: string;
  hunks?: string[];
}

export interface DocVersionActions {
  restore: (input: DocVersionRestoreInput) => Promise<DocVersionRestoreOutcome>;
}

export interface ImportActions {
  retryNote: (noteId: string) => Promise<'ok' | 'failed'>;
  retryFailed: () => Promise<{ imported: number; failed: number }>;
}

export interface AttachmentOwner {
  kind: 'task' | 'doc';
  id: string;
  ref: string;
}

export interface AttachmentActions {
  upload: (files: File[]) => Promise<void>;
  retry: (attachmentId: string) => Promise<void>;
  remove: (attachmentId: string) => Promise<WriteResult>;
}

export interface DependencyActions {
  change: (change: DependencyChange) => Promise<'ok' | 'invalid' | 'cycle' | 'missing' | 'failed'>;
}

export interface DataHooks {
  useClock: () => { today: string; now: string };
  useClockTicker: () => void;
  useHierarchy: () => QueryResult<SpaceNode[]>;
  useList: (listId: string) => QueryResult<ListInfo | null>;
  useListViews: (listId: string, viewId: string | undefined, kind: ViewKind) => ListViews;
  useBuckets: (tasks: TaskSummary[], view: ListViewOptions, firstTagOnly: boolean, listId: string) => TaskBucket[] | undefined;
  useSortedTasks: (listId: string, view: ListViewOptions) => TaskSummary[];
  useListTasks: (listId: string, view: ListView) => QueryResult<StatusGroupView[]>;
  useMyWork: (weekStart?: string) => QueryResult<MyWorkData>;
  useMyWorkCollapsed: () => readonly [ReadonlySet<string>, (collapsed: ReadonlySet<string>) => void];
  useSearch: (query: string, filters: SearchFilters) => QueryResult<SearchData>;
  useTask: (ref: string | undefined) => QueryResult<TaskView | null>;
  useAgentSession: () => { session: AgentSession | null; hidden: boolean; undoItems: UndoImportItem[]; undone: boolean };
  useSessions: (connectionId: string | null) => QueryResult<SessionPeriods>;
  useSessionDetail: (sessionId: string) => QueryResult<SessionDetail | null>;
  useSessionConnectionId: (sessionId: string) => QueryResult<string | null>;
  useConnections: () => QueryResult<Connection[]>;
  useBackup: () => QueryResult<BackupOverview>;
  useBackupActions: () => BackupActions;
  useBackupFolders: () => BackupFolderBrowser;
  useAiSettings: () => QueryResult<AiSettingsData>;
  useLocalOnlySpaceIds: () => LocalOnlySpacesState;
  useAiSettingsActions: () => AiSettingsActions;
  useGithubSettings: () => QueryResult<GithubSettingsData>;
  useGithubSettingsActions: () => GithubSettingsActions;
  useOauthRequest: (requestId: string | undefined) => QueryResult<AuthorizeAppRequest | null>;
  useOauthDecision: (requestId: string | undefined) => OauthDecisionActions;
  useGoldenReview: (state: GoldenReviewState) => QueryResult<GoldenReviewData>;
  useGoldenReviewActions: () => GoldenReviewActions;
  useAgents: () => Actor[];
  usePeople: () => Actor[];
  useAccount: () => QueryResult<{ name: string; email: string; timeZone: string; locale: Locale }>;
  useFirstAccessOpen: () => boolean;
  useGoogleSignInEnabled: () => boolean;
  useListOptions: () => ListOption[];
  usePaletteData: () => { tasks: CommandPaletteTask[]; lists: ListOption[]; recent: CommandPaletteRecent[] };
  usePaletteSearch: (query: string) => PaletteSearch;
  useListPage: (listId: string, view: ListView) => { result: QueryResult<ListPage>; pagination: ListPagination; loadMore: () => void };
  useSimulation: () => [Simulation, (patch: Partial<Simulation>) => void];
  useTaskMutations: () => TaskMutations;
  useSessionMutations: () => SessionMutations;
  useAppMutations: () => AppMutations;
  useAuth: () => AuthActions;
  useServerCheck: () => () => Promise<boolean>;
  useResetData: () => () => void;
  useCurrentUser: () => Actor;
  useRetry: () => () => void;
  useTags: () => Tag[];
  useTagUsage: () => QueryResult<TagUsage[]>;
  useFieldUsage: () => QueryResult<CustomFieldUsage[]>;
  useListFields: (listId: string | undefined) => CustomFieldDef[];
  useFavorites: () => FavoriteItem[];
  useFavoriteActions: () => FavoriteActions;
  useNotifications: () => QueryResult<NotificationsData>;
  useUnreadCount: () => number;
  useNotificationActions: () => NotificationActions;
  useTaskReminders: (taskRef: string | undefined) => QueryResult<Reminder[]>;
  useReminderActions: (taskRef: string | undefined) => ReminderActions;
  useTaskComments: (taskId: string | undefined) => QueryResult<Comment[]>;
  useCommentActions: (taskId: string | undefined) => CommentActions;
  useRefOptions: (listId: string | undefined, term: string) => RefOption[];
  useContentMutations: () => ContentMutations;
  useArchived: (query: string) => QueryResult<ArchivedData>;
  useArchivedDocs: (query: string) => QueryResult<ArchivedDocsData>;
  useTrash: () => QueryResult<TrashData>;
  useTrashMutations: () => TrashMutations;
  usePlans: () => QueryResult<MutationPlan[]>;
  usePlan: (planId: string) => QueryResult<MutationPlan | null>;
  usePendingPlans: () => number;
  useMoveSubjects: (taskIds: string[]) => QueryResult<MoveSelection>;
  useMoveDestinations: () => MoveDestination[];
  useParentCandidates: (task: { id: string; ref: string; listId: string } | undefined, query: string) => QueryResult<ParentCandidatesData>;
  useOrganizeMutations: () => OrganizeMutations;
  useChat: (chatParam: string) => ChatData;
  useChatReopenId: () => string;
  useChatContextOptions: (query: string) => ChatContextOptionsData;
  useChatActions: () => ChatActions & ChatProposalActions;
  useChatUsage: (conversationId: string | null) => ChatUsageData;
  useDocs: (location: HierarchyTarget | null) => QueryResult<DocsView>;
  useDoc: (docId: string) => QueryResult<DocDetail | null>;
  useDocEditor: (ref: string) => DocScreenEditor | null;
  useDocCount: () => number;
  useDocActions: () => DocActions;
  useDocVersions: (ref: string, enabled: boolean) => QueryResult<DocVersionsData>;
  useDocVersion: (ref: string, versionId: string | null, compare: DocVersionCompareMode) => QueryResult<DocVersionDetail | null>;
  useDocVersionActions: (ref: string) => DocVersionActions;
  useObsidianImport: () => QueryResult<ObsidianImport | null>;
  useImportActions: () => ImportActions;
  useAttachments: (owner: AttachmentOwner | null) => QueryResult<Attachment[]>;
  useAttachmentActions: (owner: AttachmentOwner | null) => AttachmentActions;
  useLinkCandidates: (taskRef: string | undefined, query: string) => LinkCandidates;
  useDependencyActions: (taskId: string | undefined) => DependencyActions;
  useTaskDocs: (taskRef: string | undefined) => QueryResult<ReferencesData>;
  useTaskDocActions: (taskId: string | undefined) => TaskDocActions;
  useDocReferences: (docRef: string) => QueryResult<ReferencesData>;
  useDocReferenceActions: (docRef: string) => DocReferenceActions;
  useTaskPullRequests: (taskRef: string | undefined) => QueryResult<TaskPullRequestRow[]>;
  useTaskPullRequestActions: (taskId: string | undefined, taskRef: string | undefined) => TaskPullRequestActions;
  useMentionCandidates: (query: string | null, kinds: readonly ('task' | 'doc')[]) => MentionCandidates;
  useTaskAi: (taskId: string | undefined) => TaskAi | undefined;
  useFilterAi: (listId: string) => FilterAi;
  useListStatuses: (listId: string) => Status[];
  useStatusEditor: (listId: string) => StatusEditorOptions | null;
  useLiveUpdates: () => void;
}

export function screenStateOf(result: QueryResult<unknown>): ScreenState {
  if (result.status === 'pending') return 'loading';
  if (result.status === 'error') return 'error';
  return 'ready';
}
