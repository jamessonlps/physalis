import { MasterKey, publicKeyFromMasterKey } from '@physalis/backup';
import { ActorId, DOC_EDITOR_SCHEMA_VERSION, DocId, ErrorResponse, UserId, ViewOptions, WorkspaceId, type ExecutionContextInput } from '@physalis/contracts';
import { createBackupOps, createSecretsKey, dispatchDueReminders, openCollabStore, openCore, SECRETS_KEY_BYTES, type ApiCore, type OpenedCore } from '@physalis/core';
import {
  collabStoreInput,
  createAgentActor,
  createAttachment,
  createChatConversation,
  createCoreFixture,
  createImportJob,
  createImportNote,
  endSession,
  grantAgentSession,
  insertChatMessage,
  insertFileRow,
  insertReminderRow,
  openTestDb,
  seedSynthetic,
  TEST_SERIALIZER_VERSION,
  TEST_USER_PASSWORD,
  versionContent,
  type TestDb,
} from '@physalis/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBackupFolderBrowser } from '../../modules/backup/folder-browser.ts';
import { createContractApp, loginOverHttp, type ContractApp } from '../../../test-kit/contract-kit.ts';
import { databaseFingerprint } from '../../../test-kit/db-fingerprint.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';
import { documentRoutes, IdRef, idSlots, readOpenApiDocument, renderRequest, routeCases, type IdKind, type RouteCase, type Skeleton } from '../../../test-kit/openapi-requests.ts';

const VIEW_OPTIONS = ViewOptions.parse({
  version: 1,
  sort: 'manual',
  groupBy: 'status',
  columns: ['priority', 'due'],
  priorities: [],
  types: [],
  showClosed: true,
  tagIds: [],
  cardFieldIds: [],
  query: '',
  filter: null,
});

function viewOptions(): Skeleton {
  return {
    version: 1,
    sort: 'manual',
    groupBy: 'status',
    columns: ['priority', 'due'],
    priorities: [],
    types: [],
    showClosed: true,
    tagIds: [new IdRef('tag', 'body.options.tagIds[0]')],
    cardFieldIds: [new IdRef('field', 'body.options.cardFieldIds[0]')],
    query: '',
    filter: null,
  };
}

const DEV_EMAIL = 'dev@physalis.local';
const clock = movableClock(new Date());
const MISSING_WORKSPACE = '019a0000-0000-7000-8000-00000000ffff';

type IdWorld = Readonly<Record<IdKind, string>>;

const UNEXERCISABLE: Readonly<Record<string, string>> = {
  'POST /workspaces/{workspaceId}/files':
    'the body is the raw file (application/octet-stream), which the OpenAPI request generator does not build, and sending needs the S3 storage, which this world does not start; its isolation (an id of other workspace in the path and in the owner gives 404, without writing) is proven in [api:attachment-isolation] (files.int.test.ts) and in [core:attachment-other-workspace]',
  'GET /workspaces/{workspaceId}/files/{fileId}/content':
    "the response is the bytes of the S3 storage, which this world does not start (the world's file is only the database row); its isolation (the id of other workspace gives 404) is proven in [api:attachment-isolation] (files.int.test.ts) and in [core:attachment-other-workspace]",
  'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages':
    'the response is text/event-stream and the send calls the model; its isolation (the conversation of other workspace and the one of another person give the 404 of one that no longer exists, without writing) is proven in [api:chat-cites-only-visible] (chat.int.test.ts) and in [core:chat-idempotent-message]',
  'POST /workspaces/{workspaceId}/chat/messages':
    'the response is text/event-stream and the send calls the model; its isolation (the context of other workspace gives context_not_found and the messageId of other workspace or of another person gives message_id_taken, without writing or creating a conversation) is proven in [core:chat-idempotent-first-turn] and in [api:chat-first-question-end-to-end]',
  'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/edits/{editId}/undo':
    'the edit exists only after an answer from the provider that calls update_task, which this world does not set up; its isolation (the conversation and the edit of other workspace give the 404 of one that no longer exists, without writing) is proven in [api:chat-edit-isolation] (chat-edits.int.test.ts)',
  'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/doc-actions/{actionId}/undo':
    'the action on a doc exists only after an answer from the provider that calls archive_doc (or another of the four), which this world does not set up; its isolation (the conversation and the action of other workspace give the 404 of one that no longer exists, without writing) is proven in [api:brain-doc-actions] (chat-doc-actions.int.test.ts)',
  'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/doc-edits/{editId}/undo':
    'the doc edit card exists only after an answer from the provider that calls edit_doc, which this world does not set up; its isolation (the conversation of another person, the one of other workspace, the one that no longer exists and the workspace swapped in the path give 404, without writing) is proven in [api:brain-revert-over-http] (chat-doc-edits.int.test.ts)',
  'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/structure-actions/{actionId}/undo':
    'the action on the structure exists only after an answer from the provider that calls create_folder (or another of the six), which this world does not set up; its isolation (the conversation and the action of other workspace give the 404 of one that no longer exists, without writing) is proven in [api:brain-structure-acceptance] (brain-structure.int.test.ts)',
  'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/retry':
    'the response is text/event-stream and the try again calls the model; its isolation (the conversation of other workspace and the one of another person give the 404 of one that no longer exists, without writing) is proven in [api:chat-cites-only-visible] (chat.int.test.ts)',
  'PUT /workspaces/{workspaceId}/ai/providers/{provider}/credential':
    'the {provider} in the path is a provider of the catalog, not a workspace id, and the generator only knows how to swap ids; its isolation (foreign workspace and workspace that does not exist give the same 404, without writing, and its own gives 200) is proven in [api:ai-credential-isolation], in this file',
  'DELETE /workspaces/{workspaceId}/ai/providers/{provider}/credential':
    'the {provider} in the path is a provider of the catalog, not a workspace id, and the generator only knows how to swap ids; its isolation (foreign workspace and workspace that does not exist give the same 404, without writing, and its own gives 200) is proven in [api:ai-credential-isolation], in this file',
  'GET /workspaces/{workspaceId}/oauth/requests/{requestId}':
    'the OAuth authorization request belongs to the installation, not to a workspace (it is born before anyone chooses the workspace) and stays tied to the browser by the flow cookie, which the generator does not have; the foreign workspace and the one that no longer exists give the same 404, and other browser too, without writing, in [api:oauth-refusals] (oauth-refusals.int.test.ts)',
  'POST /workspaces/{workspaceId}/oauth/requests/{requestId}/approve':
    'the OAuth authorization request belongs to the installation, not to a workspace (it is born before anyone chooses the workspace) and stays tied to the browser by the flow cookie, which the generator does not have; the foreign workspace and the one that no longer exists give the same 404, and other browser too, without writing, in [api:oauth-refusals] (oauth-refusals.int.test.ts)',
  'POST /workspaces/{workspaceId}/oauth/requests/{requestId}/deny':
    'the OAuth authorization request belongs to the installation, not to a workspace (it is born before anyone chooses the workspace) and stays tied to the browser by the flow cookie, which the generator does not have; the foreign workspace and the one that no longer exists give the same 404, and other browser too, without writing, in [api:oauth-refusals] (oauth-refusals.int.test.ts)',
};

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

const S3_DESTINATION = {
  kind: 's3',
  endpoint: 'https://s3.example.test',
  region: 'us-east-1',
  bucket: 'bucket-of-isolation',
  prefix: 'physalis/',
  forcePathStyle: true,
  accessKeyId: 'AKIAISOLATION',
  secretAccessKey: `secret-${randomBytes(12).toString('hex')}`,
} as const;

const EXAMPLES: Readonly<Record<string, readonly Skeleton[]>> = {
  'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/proposals/{proposalId}/accept': [{ listId: new IdRef('list', 'body.listId'), taskIndexes: [0] }],
  'PUT /workspaces/{workspaceId}/backup/destination': [{ kind: 'folder' }, S3_DESTINATION],
  'POST /workspaces/{workspaceId}/connections': [
    { name: 'Isolation connection', scopes: ['tasks:write'], places: [{ kind: 'workspace' }] },
    { name: 'Isolation connection', scopes: [], places: [{ kind: 'space', id: new IdRef('space', 'body.places[0].id') }] },
    { name: 'Isolation connection', scopes: [], places: [{ kind: 'folder', id: new IdRef('folder', 'body.places[0].id') }] },
    { name: 'Isolation connection', scopes: [], places: [{ kind: 'list', id: new IdRef('list', 'body.places[0].id') }] },
  ],
  'PATCH /workspaces/{workspaceId}/connections/{connectionId}': [
    { name: 'Connection renamed' },
    { scopes: ['docs:write'] },
    { places: [{ kind: 'space', id: new IdRef('space', 'body.places[0].id') }] },
  ],
  'PUT /workspaces/{workspaceId}/ai/brain-abilities': [{ group: 'structure', enabled: false }],
  'PUT /workspaces/{workspaceId}/ai/app-models': [{ cloud: { provider: 'fake', model: 'fake-chat' }, local: { provider: 'fake_local', model: 'fake-local-chat' } }],
  'POST /workspaces/{workspaceId}/spaces/{spaceId}/reorder': [{ beforeSpaceId: null, afterSpaceId: null }],
  'POST /workspaces/{workspaceId}/folders/{folderId}/move': [{ spaceId: new IdRef('space', 'body.spaceId'), parentFolderId: null, beforeFolderId: null, afterFolderId: null }],
  'POST /workspaces/{workspaceId}/lists/{listId}/move': [{ spaceId: new IdRef('space', 'body.spaceId'), folderId: new IdRef('folder', 'body.folderId'), beforeListId: null, afterListId: null }],
  'POST /workspaces/{workspaceId}/docs/{doc}/move': [
    { location: { kind: 'folder', id: new IdRef('folder', 'body.location.id') }, beforeDocId: null, afterDocId: null },
    { location: { kind: 'list', id: new IdRef('list', 'body.location.id') }, beforeDocId: null, afterDocId: null },
  ],
  'POST /workspaces/{workspaceId}/golden-review/{candidateId}/decision': [{ decision: 'accept', cause: 'ranking', note: 'Note of isolation' }, { decision: 'reject' }],
  'POST /workspaces/{workspaceId}/tasks/move': [
    { tasks: [{ taskId: new IdRef('task', 'body.tasks[0].taskId'), expectedRevision: 1 }], toListId: new IdRef('otherList', 'body.toListId') },
    {
      tasks: [{ taskId: new IdRef('task', 'body.tasks[0].taskId'), expectedRevision: 1 }],
      toListId: new IdRef('otherList', 'body.toListId'),
      statusMap: [{ fromStatusId: new IdRef('status', 'body.statusMap[0].fromStatusId'), toStatusId: new IdRef('otherStatus', 'body.statusMap[0].toStatusId') }],
    },
  ],
  'POST /workspaces/{workspaceId}/docs': [
    { title: 'Isolation doc', location: { kind: 'space', id: new IdRef('space', 'body.location.id') } },
    { title: 'Isolation doc', location: { kind: 'folder', id: new IdRef('folder', 'body.location.id') } },
    { title: 'Isolation doc', location: { kind: 'list', id: new IdRef('list', 'body.location.id') } },
  ],
  'PATCH /workspaces/{workspaceId}/lists/{listId}/statuses/{statusId}': [{ name: `Renamed in isolation ${randomUUID().slice(0, 8)}` }],
  'POST /workspaces/{workspaceId}/lists/{listId}/statuses/{statusId}/reorder': [{ beforeStatusId: null, afterStatusId: null }],
  'PUT /workspaces/{workspaceId}/lists/{listId}/statuses': [{ source: { kind: 'template', templateId: 'kanban' } }, { source: { kind: 'list', listId: new IdRef('otherList', 'body.source.listId') } }],
  'PATCH /workspaces/{workspaceId}/tags/{tagId}': [{ name: `Renamed one in isolation ${randomUUID().slice(0, 8)}` }],
  'POST /workspaces/{workspaceId}/fields': [
    { name: `Text of isolation ${randomUUID().slice(0, 8)}`, type: 'text', options: [], listIds: [new IdRef('list', 'body.listIds[0]')] },
    { name: `Dropdown of isolation ${randomUUID().slice(0, 8)}`, type: 'dropdown', options: [{ label: 'High', color: 'red' }], listIds: [] },
  ],
  'PATCH /workspaces/{workspaceId}/fields/{fieldId}': [
    { name: `Renamed in isolation ${randomUUID().slice(0, 8)}`, listIds: [new IdRef('list', 'body.listIds[0]')] },
    { options: [{ id: new IdRef('option', 'body.options[0].id'), label: 'Very high', color: 'red' }] },
  ],
  'PATCH /workspaces/{workspaceId}/tasks/{task}/fields': [
    { changes: [{ fieldId: new IdRef('field', 'body.changes[0].fieldId'), value: new IdRef('option', 'body.changes[0].value') }] },
  ],
  'PUT /workspaces/{workspaceId}/tasks/{task}/recurrence': [{ recurrence: { rule: { kind: 'daily' }, from: 'due' } }],
  'POST /workspaces/{workspaceId}/tasks/{task}/reminders': [
    { kind: 'before_due', daysBefore: 1, time: '09:00' },
    { kind: 'at', at: new Date(clock.now().getTime() + DAY_MS).toISOString() },
  ],
  'POST /workspaces/{workspaceId}/tasks/move/undo': [{ moves: [{ taskId: new IdRef('task', 'body.moves[0].taskId'), revision: 2 }] }],
  'POST /workspaces/{workspaceId}/tasks/bulk': [
    { tasks: [{ taskId: new IdRef('task', 'body.tasks[0].taskId'), expectedRevision: 1 }], changes: { priority: 'high' } },
  ],
  'POST /workspaces/{workspaceId}/tasks/bulk/undo': [{ steps: [{ taskId: new IdRef('task', 'body.steps[0].taskId'), revision: 2 }] }],
  'PATCH /workspaces/{workspaceId}/checklists/{checklistId}/items/{itemId}': [{ done: true }],
  'POST /workspaces/{workspaceId}/tasks/archive': [{ tasks: [{ taskId: new IdRef('task', 'body.tasks[0].taskId'), expectedRevision: 1 }] }],
  'POST /workspaces/{workspaceId}/tasks/restore': [{ taskIds: [new IdRef('archivedTask', 'body.taskIds[0]')] }],
  'POST /workspaces/{workspaceId}/tasks/{task}/links': [{ relation: 'blocks', otherTaskId: new IdRef('afterTask', 'body.otherTaskId') }],
  'POST /workspaces/{workspaceId}/tasks/{task}/docs': [{ docId: new IdRef('linkableDoc', 'body.docId') }],
  'POST /workspaces/{workspaceId}/tasks/{task}/pull-requests': [{ url: 'https://github.com/Physalis/App/pull/2' }],
  'PUT /workspaces/{workspaceId}/github/credential': [{ token: 'github_pat_isolation0123456789abcdef' }],
  'POST /workspaces/{workspaceId}/tasks/{task}/parent': [{ expectedRevision: 1, parentTaskId: new IdRef('parentTask', 'body.parentTaskId') }],
  'POST /workspaces/{workspaceId}/lists/{listId}/views': [{ kind: 'board', name: 'View of isolation', options: viewOptions() }],
  'PATCH /workspaces/{workspaceId}/lists/{listId}/views/{viewId}': [{ expectedRevision: 1, name: 'Renamed one in isolation', options: viewOptions() }],
  'PUT /workspaces/{workspaceId}/lists/{listId}/origin-views': [{ kind: 'list', expectedRevision: null, options: viewOptions() }],
  'PUT /workspaces/{workspaceId}/spaces/{spaceId}/ai-policy': [{ aiPolicy: 'local_only' }],
  'POST /workspaces/{workspaceId}/lists/{listId}/ai/filter': [{ phrase: 'urgent tasks with no assignee', today: '2026-11-19' }],
  'POST /workspaces/{workspaceId}/docs/{doc}/versions/{versionId}/restore': [{ baseVersionId: new IdRef('currentDocVersion', 'body.baseVersionId') }],
};

const UNKNOWN_TAG = 'the tag asked for that no longer exists in the workspace (from other workspace or nonexistent) is the validation unknown_tag (422) of the contract, the same as an id that no longer exists';
const UNKNOWN_FIELD = 'the field asked for that no longer exists in the workspace (from other workspace or nonexistent) is the validation unknown_field (422) of the contract, the same as an id that no longer exists';

const NOT_404_SLOTS: Readonly<Record<string, string>> = {
  'POST /workspaces/{workspaceId}/tasks/{task}/reorder body.beforeTaskId':
    'the neighbor is checked against the destination column: the one that is not there (from other workspace or nonexistent) is the conflict order (409) of the contract',
  'POST /workspaces/{workspaceId}/tasks/{task}/reorder body.afterTaskId':
    'the neighbor is checked against the destination column: the one that is not there (from other workspace or nonexistent) is the conflict order (409) of the contract',
  'POST /workspaces/{workspaceId}/tasks/move body.statusMap[0].fromStatusId':
    'the map is only read by the status of each task: with the source from other workspace (or nonexistent), the status of the task stays without an entry and is the validation status_mapping (422)',
  'POST /workspaces/{workspaceId}/tasks/move body.statusMap[0].toStatusId':
    'the destination of the map is checked against the statuses of the destination list: the one from other workspace (or nonexistent) is the validation status_outside_list (422)',
  'PUT /workspaces/{workspaceId}/tasks/{task}/tags body.tagIds[0]':
    'the tag asked for that no longer exists in the workspace (from other workspace or nonexistent) is the validation unknown_tag (422) of the contract, the same as an id that no longer exists',
  'PUT /workspaces/{workspaceId}/checklists/{checklistId}/items/order body.itemIds[0]':
    'the order asked for is checked against the items of the checklist: the item from other workspace (or nonexistent) is the validation order_mismatch (422) of the contract, the same as an id that no longer exists',
  'POST /workspaces/{workspaceId}/fields body.listIds[0]':
    'the list asked for that no longer exists in the workspace (from other workspace or nonexistent) is the validation unknown_list (422) of the contract, the same as an id that no longer exists',
  'PATCH /workspaces/{workspaceId}/fields/{fieldId} body.listIds[0]':
    'the list asked for that no longer exists in the workspace (from other workspace or nonexistent) is the validation unknown_list (422) of the contract, the same as an id that no longer exists',
  'PATCH /workspaces/{workspaceId}/fields/{fieldId} body.options[0].id':
    'the option asked for that is not of the field (from other workspace or nonexistent) is the validation unknown_option (422) of the contract, the same as an id that no longer exists',
  'PATCH /workspaces/{workspaceId}/tasks/{task}/fields body.changes[0].fieldId':
    'the field asked for that no longer exists in the workspace (from other workspace or nonexistent) is the validation unknown_field (422) of the contract, the same as an id that no longer exists',
  'PATCH /workspaces/{workspaceId}/tasks/{task}/fields body.changes[0].value':
    'the option asked for that is not of the field (from other workspace or nonexistent) is the validation unknown_option (422) of the contract, the same as an id that no longer exists',
  'POST /workspaces/{workspaceId}/lists/{listId}/views body.options.tagIds[0]': UNKNOWN_TAG,
  'PATCH /workspaces/{workspaceId}/lists/{listId}/views/{viewId} body.options.tagIds[0]': UNKNOWN_TAG,
  'PUT /workspaces/{workspaceId}/lists/{listId}/origin-views body.options.tagIds[0]': UNKNOWN_TAG,
  'POST /workspaces/{workspaceId}/lists/{listId}/views body.options.cardFieldIds[0]': UNKNOWN_FIELD,
  'PATCH /workspaces/{workspaceId}/lists/{listId}/views/{viewId} body.options.cardFieldIds[0]': UNKNOWN_FIELD,
  'PUT /workspaces/{workspaceId}/lists/{listId}/origin-views body.options.cardFieldIds[0]': UNKNOWN_FIELD,
  'GET /workspaces/{workspaceId}/lists/{listId}/tasks query.tag':
    'list filter: a tag that is not of the workspace matches no task, and the empty page is the same as that of an id that no longer exists',
  'GET /workspaces/{workspaceId}/lists/{listId}/tasks query.tag[0]':
    'list filter: a tag that is not of the workspace matches no task, and the empty page is the same as that of an id that no longer exists',
  'POST /workspaces/{workspaceId}/docs/{doc}/versions/{versionId}/restore body.baseVersionId':
    'the base is checked against the latest version of the doc: the one that is not its own (from other workspace or nonexistent) is the conflict revision (409) of the contract, the same as an id that no longer exists',
  'GET /workspaces/{workspaceId}/lists/{listId}/tasks query.assignee':
    'list filter: an assignee who is not of the workspace matches no task, and the empty page is the same as that of an id that no longer exists',
};

const QUERIES: Readonly<Record<string, readonly Skeleton[]>> = {
  'GET /workspaces/{workspaceId}/docs': [
    { spaceId: new IdRef('space', 'query.spaceId') },
    { folderId: new IdRef('folder', 'query.folderId') },
    { listId: new IdRef('list', 'query.listId') },
  ],
};

const PATH_KINDS: Readonly<Record<string, Readonly<Record<string, IdKind>>>> = {
  'POST /workspaces/{workspaceId}/reminders/{reminderId}/retry': { reminderId: 'failedReminder' },
  'POST /workspaces/{workspaceId}/docs/{doc}/restore': { doc: 'archivedDoc' },
  'POST /workspaces/{workspaceId}/docs/{doc}/archive': { doc: 'archivableDoc' },
  'DELETE /workspaces/{workspaceId}/docs/{doc}': { doc: 'deletableDoc' },
  'POST /workspaces/{workspaceId}/docs/{doc}/restore-from-trash': { doc: 'trashedDoc' },
  'DELETE /workspaces/{workspaceId}/trash/docs/{doc}': { doc: 'purgeableDoc' },
  'DELETE /workspaces/{workspaceId}/tasks/{task}': { task: 'deletableTask' },
  'POST /workspaces/{workspaceId}/tasks/{task}/restore-from-trash': { task: 'trashedTask' },
  'DELETE /workspaces/{workspaceId}/trash/{task}': { task: 'purgeableTask' },
  'DELETE /workspaces/{workspaceId}/lists/{listId}/statuses/{statusId}': { statusId: 'activeStatus' },
  'GET /workspaces/{workspaceId}/agent-sessions/{sessionId}/undo': { sessionId: 'endedSession' },
  'GET /workspaces/{workspaceId}/docs/{doc}/versions': { doc: 'versionedDoc' },
  'GET /workspaces/{workspaceId}/docs/{doc}/versions/{versionId}': { doc: 'versionedDoc' },
  'POST /workspaces/{workspaceId}/docs/{doc}/versions/{versionId}/restore': { doc: 'versionedDoc' },
  'GET /workspaces/{workspaceId}/docs/{doc}/restores/{operationId}': { doc: 'versionedDoc' },
  'POST /workspaces/{workspaceId}/agent-sessions/{sessionId}/undo': { sessionId: 'endedSession' },
  'DELETE /workspaces/{workspaceId}/tasks/{task}/docs/{linkId}': { linkId: 'docLink' },
};

const document = readOpenApiDocument();
const { cases, failures } = routeCases(document, { include: (path) => path.includes('{workspaceId}'), examples: EXAMPLES, queries: QUERIES, pathKinds: PATH_KINDS });

let testDb: TestDb;
let opened: OpenedCore;
let core: ApiCore;
let app: ContractApp;
let sessionToken: string;
let backupRoot: string;
let aurora: ExecutionContextInput;
let breezeWorld: IdWorld;
let strangerWorld: IdWorld;

const key = () => `world-${randomUUID()}`;
let fileCounter = 0;

async function buildIds(ctx: ExecutionContextInput, label: string): Promise<IdWorld> {
  const now = clock.now();
  const space = (await core.createSpace(ctx, { name: `Space ${label}` }, key())).response.id;
  const folder = (await core.createFolder(ctx, { spaceId: space, name: `Folder ${label}` }, key())).response.id;
  const list = (await core.createList(ctx, { spaceId: space, folderId: folder, name: `List ${label}` }, key())).response.id;
  const hierarchy = await core.getHierarchy(ctx);
  const statuses = hierarchy.spaces.flatMap((item) => item.folders.flatMap((candidate) => candidate.lists)).find((candidate) => candidate.id === list)?.statuses ?? [];
  const status = statuses.find((candidate) => candidate.group === 'not_started')?.id ?? '';
  const activeStatus = statuses.find((candidate) => candidate.group === 'active')?.id ?? '';
  const otherList = (await core.createList(ctx, { spaceId: space, folderId: folder, name: `Another list ${label}` }, key())).response.id;
  const otherStatuses = (await core.getHierarchy(ctx)).spaces.flatMap((item) => item.folders.flatMap((candidate) => candidate.lists)).find((candidate) => candidate.id === otherList)?.statuses ?? [];
  const otherStatus = otherStatuses.find((candidate) => candidate.group === 'active')?.id ?? '';
  const task = async (title: string, dueDate: string | null = null) =>
    (await core.createTask(ctx, { listId: list, title: `${title} ${label}`, dueDate }, key(), now)).response.id;
  const dueDate = new Date(now.getTime() + 30 * DAY_MS).toISOString().slice(0, 10);
  const [first, second, third] = [await task('First', dueDate), await task('Second'), await task('Third')];
  const archivedTask = await task('Archived one');
  await core.archiveTasks(ctx, { tasks: [{ taskId: archivedTask, expectedRevision: 1 }] }, key());
  const deletableTask = await task('To delete');
  const trashedTask = await task('In Trash to restore');
  const purgeableTask = await task('In Trash to delete for good');
  for (const trashed of [trashedTask, purgeableTask]) await core.deleteTask(ctx, trashed, { expectedRevision: 1 }, key());
  const reminder = async (offsetMs: number) => (await core.createReminder(ctx, first, { kind: 'at', at: new Date(now.getTime() + offsetMs).toISOString() }, key(), now)).response.id;
  const scheduled = await reminder(DAY_MS);
  const failedReminder = (
    await insertReminderRow(testDb.db, { workspaceId: ctx.workspaceId, itemId: first, authorActorId: ctx.actorId, state: 'failed', errorCode: 'dispatch_failed', attempts: 5 })
  ).id;
  await reminder(MINUTE_MS);
  await dispatchDueReminders(testDb.db, ctx.workspaceId, new Date(now.getTime() + 2 * MINUTE_MS), { lastAttempt: false });
  const [notification] = (await core.listNotifications(ctx, { limit: 1 })).items;
  if (notification === undefined) throw new Error('the trigger should have generated a notification');
  const field = (
    await core.createField(ctx, { name: `Field ${label} ${randomUUID().slice(0, 8)}`, type: 'dropdown', options: [{ label: 'High', color: 'red' }], listIds: [list] }, key())
  ).response;
  const comment = (await core.addComment(ctx, first, { bodyMd: `Comment ${label}` }, key())).response.id;
  const doc = (await core.createDoc(ctx, { title: `Doc ${label}`, location: { kind: 'space', id: space }, contentMd: `Doc text ${label}` }, key())).response.id;
  const makeDoc = async (title: string) => (await core.createDoc(ctx, { title: `${title} ${label}`, location: { kind: 'space', id: space }, contentMd: `Text of the ${title} ${label}` }, key())).response.id;
  const archivedDoc = await makeDoc('Doc archived');
  await core.archiveDoc(ctx, archivedDoc, key());
  const [archivableDoc, deletableDoc, trashedDoc, purgeableDoc] = [await makeDoc('Doc to archive'), await makeDoc('Doc to delete'), await makeDoc('Doc in Trash'), await makeDoc('Doc to delete for good')];
  for (const trashed of [trashedDoc, purgeableDoc]) await core.deleteDoc(ctx, trashed, key());
  const versionedDoc = await makeDoc('Doc with history');
  const { docVersion, currentDocVersion, docRestore } = await (async () => {
    const collab = openCollabStore(testDb.connectionString);
    try {
      const docKey = { workspaceId: WorkspaceId.parse(ctx.workspaceId), docItemId: DocId.parse(versionedDoc) };
      await collab.storeBaseline({ ...docKey, ...versionContent(`Text of Doc with history ${label}`), schemaVersion: DOC_EDITOR_SCHEMA_VERSION, serializerVersion: TEST_SERIALIZER_VERSION });
      await collab.store(
        collabStoreInput({ ...docKey, state: new Uint8Array(randomBytes(16)), projectionMd: `Text changed ${label}`, appliedOperationIds: [], schemaVersion: DOC_EDITOR_SCHEMA_VERSION, authors: [ActorId.parse(ctx.actorId)] }),
      );
      const versions = await core.listDocVersions(ctx, versionedDoc, {});
      const oldest = versions.items.at(-1)?.id ?? '';
      const current = versions.current ?? '';
      const restored = (await core.restoreDocVersion(ctx, versionedDoc, oldest, { baseVersionId: current }, key())).response.operationId;
      await collab.failOperation({ ...docKey, operationId: restored, code: 'apply_failed' });
      return { docVersion: oldest, currentDocVersion: current, docRestore: restored };
    } finally {
      await collab.close();
    }
  })();
  const checklist = (await core.createChecklist(ctx, first, { title: `Checklist ${label}` }, key())).response;
  const checklistItem = (await core.addChecklistItem(ctx, checklist.id, { text: `Item ${label}` }, key())).response.items[0]?.id ?? '';
  const link = (await core.createTaskLink(ctx, first, { relation: 'related', otherTaskId: second }, key())).response.id;
  const linkableDoc = await makeDoc('Doc to link');
  const docLink = (await core.createTaskDocLink(ctx, first, { docId: doc }, key())).response.id;
  const pullRequest = (await core.linkPullRequest(ctx, first, { url: 'Physalis/App#1' }, key())).response.id;
  const tag = (await core.createTag(ctx, { name: `Tag ${label} ${randomUUID().slice(0, 8)}`, color: 'blue' }, key())).response.id;
  const agentActor = async (name: string) => (await createAgentActor(testDb.db, { workspaceId: ctx.workspaceId, name: `${name} ${label} ${randomUUID().slice(0, 8)}` })).id;
  const withSession = await grantAgentSession(testDb.db, { ctx, agentActorId: await agentActor('Agent with period'), now });
  const free = await agentActor('Agent free');
  const ended = await grantAgentSession(testDb.db, { ctx, agentActorId: await agentActor('Agent closed'), now });
  await endSession(core, ctx, ended.sessionId, now);
  const session = withSession.sessionId;
  const endedSession = ended.sessionId;
  const readyFile = async () => {
    fileCounter += 1;
    const { item } = await insertFileRow(testDb.db, {
      workspaceId: ctx.workspaceId,
      authorActorId: ctx.actorId,
      ref: `FILE-${String(fileCounter)}`,
      title: `file-${label}-${String(fileCounter)}.pdf`,
      state: 'available',
      sizeBytes: 8,
      sha256: 'a'.repeat(64),
      availableAt: now,
    });
    return item.id;
  };
  const file = await readyFile();
  const attachment = (await createAttachment(testDb.db, { workspaceId: ctx.workspaceId, ownerItemId: first, fileItemId: await readyFile(), authorActorId: ctx.actorId })).id;
  const agentCtx = withSession.ctx;
  const plan = (await core.proposePlan(agentCtx, { kind: 'archive', title: `Plan ${label}`, taskIds: [third] }, key(), now)).response.id;
  const importJob = await createImportJob(testDb.db, { workspaceId: ctx.workspaceId, sessionId: session, agentActorId: withSession.ctx.actorId, vault: `Vault ${label}` });
  const importNote = await createImportNote(testDb.db, { workspaceId: ctx.workspaceId, importJobId: importJob.id, rawContent: `Raw content ${label}`, spaceId: space });
  const { item: conversation } = await createChatConversation(testDb.db, { workspaceId: ctx.workspaceId, authorActorId: ctx.actorId, title: `Chat ${label}` });
  await insertChatMessage(testDb.db, { workspaceId: ctx.workspaceId, conversationItemId: conversation.id, authorActorId: ctx.actorId, parts: [{ type: 'text', text: `Question ${label}` }] });
  const proposalId = randomUUID();
  const answer = await insertChatMessage(testDb.db, {
    workspaceId: ctx.workspaceId,
    conversationItemId: conversation.id,
    role: 'assistant',
    parts: [
      { type: 'text', text: `Answer ${label}` },
      { type: 'task_proposal', proposalId, listId: list, tasks: [{ title: `Task proposed ${label}`, description: null, dueDate: null, priority: null }] },
    ],
  });
  await core.rateChatMessage(ctx, conversation.id, answer.id, { rating: 'down', reason: 'not_found' }, key());
  const candidate = (await core.listGoldenReview(ctx, { state: 'pending' })).items.find((found) => found.answer.id === answer.id)?.id ?? '';
  return {
    workspace: ctx.workspaceId,
    space,
    folder,
    list,
    otherList,
    status,
    otherStatus,
    activeStatus,
    task: first,
    archivedTask,
    deletableTask,
    trashedTask,
    purgeableTask,
    parentTask: second,
    beforeTask: second,
    afterTask: third,
    actor: ctx.actorId,
    agent: withSession.ctx.actorId,
    freeAgent: free,
    token: withSession.tokenId,
    session,
    endedSession,
    tag,
    doc,
    archivedDoc,
    archivableDoc,
    deletableDoc,
    trashedDoc,
    purgeableDoc,
    versionedDoc,
    docVersion,
    currentDocVersion,
    docRestore,
    reminder: scheduled,
    failedReminder,
    conversation: conversation.id,
    chatMessage: answer.id,
    chatProposal: proposalId,
    notification: notification.id,
    comment,
    checklist: checklist.id,
    checklistItem,
    field: field.id,
    option: field.options[0]?.id ?? '',
    link,
    linkableDoc,
    docLink,
    pullRequest,
    view: (await core.createView(ctx, list, { kind: 'list', name: `View ${label}`, options: VIEW_OPTIONS }, key())).response.id,
    file,
    attachment,
    plan,
    import: importJob.id,
    importNote: importNote.id,
    goldenCandidate: candidate,
  };
}

async function memberContext(userId: UserId, workspaceId: string): Promise<ExecutionContextInput> {
  const actorId = await core.resolveActor(userId, WorkspaceId.parse(workspaceId));
  if (actorId === null) throw new Error('the dev user should be a member of the workspace');
  return { workspaceId, actorId: ActorId.parse(actorId) };
}

beforeAll(async () => {
  testDb = await openTestDb();
  opened = openCore(testDb.connectionString, {}, { secretsKey: createSecretsKey(randomBytes(SECRETS_KEY_BYTES)) });
  core = opened.core;
  backupRoot = await mkdtemp(join(tmpdir(), 'physalis-isolation-'));
  await mkdir(join(backupRoot, 'one-folder'));
  app = createContractApp(core, clock, undefined, { backupFolders: createBackupFolderBrowser({ root: backupRoot, rootLabel: '/root/of/isolation' }) });
  sessionToken = await loginOverHttp(app, DEV_EMAIL, TEST_USER_PASSWORD);
  const user = await core.authenticate(sessionToken, clock.now());
  if (user === null) throw new Error('the login session should open');
  const [auroraSeed, breezeSeed] = (await seedSynthetic(testDb)).workspaces;
  aurora = await memberContext(UserId.parse(user.id), auroraSeed.id);
  breezeWorld = await buildIds(await memberContext(UserId.parse(user.id), breezeSeed.id), 'from Breeze');
  const stranger = await createCoreFixture(testDb.db, "Someone else's workspace");
  strangerWorld = await buildIds(stranger.ctx, 'foreign');
  await createBackupOps(testDb.db).publishOpsKey(publicKeyFromMasterKey(MasterKey.fromBytes(randomBytes(32))), 'abcdef01', clock.now());
});

afterAll(async () => {
  await opened.close();
  await testDb.dispose();
  await rm(backupRoot, { recursive: true, force: true });
});

interface Outcome {
  readonly status: number;
  readonly body: string;
}

async function send(routeCase: RouteCase, resolve: (ref: IdRef) => string): Promise<Outcome> {
  const { url, init } = renderRequest(routeCase, resolve, sessionToken);
  const response = await app.request(url, init);
  return { status: response.status, body: await response.text() };
}

function withoutTrace(outcome: Outcome) {
  const parsed = ErrorResponse.safeParse(JSON.parse(outcome.body));
  if (!parsed.success) return { status: outcome.status, body: outcome.body };
  const { traceId, ...error } = parsed.data.error;
  expect(traceId).toMatch(/^[0-9a-f]{32}$/);
  return { status: outcome.status, error };
}

function notFoundOf(outcome: Outcome, what: string) {
  expect(outcome.status, `${what}: ${outcome.body}`).toBe(404);
  const { traceId, ...error } = ErrorResponse.parse(JSON.parse(outcome.body)).error;
  expect(traceId).toMatch(/^[0-9a-f]{32}$/);
  expect(error.code).toBe('not_found');
  return error;
}

const caseName = (routeCase: RouteCase) => (routeCase.variant === 0 ? routeCase.route : `${routeCase.route} (variant ${String(routeCase.variant)})`);
const workspaceRoutes = () => documentRoutes(document, (path) => path.includes('{workspaceId}'));

describe('[api:routes-isolation] no workspace route crosses workspaces', () => {
  it('[api:routes-isolation] every route with {workspaceId} in openapi.json becomes a test case, or is in the exceptions with a reason', () => {
    const routes = workspaceRoutes();
    const covered = new Set(cases.map((routeCase) => routeCase.route));

    expect(routes.length).toBeGreaterThan(30);
    expect(failures.filter((failure) => !(failure.route in UNEXERCISABLE))).toEqual([]);
    expect(routes.filter((route) => !covered.has(route) && !(route in UNEXERCISABLE))).toEqual([]);
    for (const [route, reason] of Object.entries(UNEXERCISABLE)) {
      expect(routes).toContain(route);
      expect(reason.trim()).not.toBe('');
    }
    for (const route of Object.keys(EXAMPLES)) expect(routes).toContain(route);
    const slotsInCases = new Set(cases.flatMap((routeCase) => idSlots(routeCase.request).map((slot) => `${routeCase.route} ${slot.location}`)));
    for (const slot of Object.keys(NOT_404_SLOTS)) expect(slotsInCases).toContain(slot);
  });

  it.each(cases.filter((routeCase) => !(routeCase.route in UNEXERCISABLE)).map((routeCase) => [caseName(routeCase), routeCase] as const))(
    '[api:routes-isolation] %s: a workspace and the ids of another workspace get a 404 without writing anything, and with the own ids it succeeds',
    async (_name, routeCase) => {
      const own = await buildIds(aurora, 'from Aurora');
      const before = await databaseFingerprint(testDb.db.$client);

      const foreignPath = notFoundOf(await send(routeCase, (ref) => strangerWorld[ref.kind]), 'foreign workspace');
      const missingPath = notFoundOf(await send(routeCase, (ref) => (ref.kind === 'workspace' ? MISSING_WORKSPACE : strangerWorld[ref.kind])), 'workspace that does not exist');
      expect(foreignPath).toEqual({ code: 'not_found', message: 'Not found.', details: { resource: 'workspace' } });
      expect(missingPath).toEqual(foreignPath);

      const slots = idSlots(routeCase.request).filter((slot) => slot.kind !== 'workspace');
      for (const slot of slots) {
        const swap = (value: (ref: IdRef) => string) => (ref: IdRef) => (ref.location === slot.location ? value(ref) : own[ref.kind]);
        const replies = {
          missing: await send(routeCase, swap(() => randomUUID())),
          stranger: await send(routeCase, swap((ref) => strangerWorld[ref.kind])),
          sibling: await send(routeCase, swap((ref) => breezeWorld[ref.kind])),
        };
        if (`${routeCase.route} ${slot.location}` in NOT_404_SLOTS) {
          expect(withoutTrace(replies.stranger), slot.location).toEqual(withoutTrace(replies.missing));
          expect(withoutTrace(replies.sibling), slot.location).toEqual(withoutTrace(replies.missing));
          continue;
        }
        const missing = notFoundOf(replies.missing, `${slot.location} that no longer exists`);
        expect(notFoundOf(replies.stranger, `${slot.location} of the foreign workspace`), slot.location).toEqual(missing);
        expect(notFoundOf(replies.sibling, `${slot.location} from Breeze`), slot.location).toEqual(missing);
      }

      expect(await databaseFingerprint(testDb.db.$client)).toEqual(before);

      const control = await send(routeCase, (ref) => own[ref.kind]);
      expect(control.status, control.body).toBeGreaterThanOrEqual(200);
      expect(control.status, control.body).toBeLessThan(300);
    },
  );
});

describe('[api:ai-credential-isolation] the AI credential does not cross workspaces', () => {
  async function credential(method: 'PUT' | 'DELETE', workspaceId: string, provider: string): Promise<Outcome> {
    const response = await app.request(`/workspaces/${workspaceId}/ai/providers/${provider}/credential`, {
      method,
      headers: { Authorization: `Bearer ${sessionToken}`, 'Idempotency-Key': `isolation-${randomUUID()}`, ...(method === 'PUT' ? { 'Content-Type': 'application/json' } : {}) },
      ...(method === 'PUT' ? { body: JSON.stringify({ secret: provider === 'ollama' ? 'http://127.0.0.1:11434' : `k-${randomBytes(24).toString('hex')}` }) } : {}),
    });
    return { status: response.status, body: await response.text() };
  }

  it.each([
    ['PUT', 'anthropic'],
    ['PUT', 'ollama'],
    ['DELETE', 'openai'],
  ] as const)('[api:ai-credential-isolation] %s of the credential (%s): a foreign workspace and one that does not exist give the same 404 without writing, and the own one gives 200', async (method, provider) => {
    if (method === 'DELETE') expect((await credential('PUT', aurora.workspaceId, provider)).status).toBe(200);
    const before = await databaseFingerprint(testDb.db.$client);

    const foreign = notFoundOf(await credential(method, strangerWorld.workspace, provider), 'foreign workspace');
    const missing = notFoundOf(await credential(method, MISSING_WORKSPACE, provider), 'workspace that does not exist');
    expect(foreign).toEqual({ code: 'not_found', message: 'Not found.', details: { resource: 'workspace' } });
    expect(missing).toEqual(foreign);
    expect(await databaseFingerprint(testDb.db.$client)).toEqual(before);

    const control = await credential(method, aurora.workspaceId, provider);
    expect(control.status, control.body).toBe(200);
  });
});

describe('[api:chat-proposal-isolation] the chat\'s task proposal does not cross workspaces', () => {
  async function decide(action: 'accept' | 'discard', workspaceId: string, world: IdWorld): Promise<Outcome> {
    const url = `/workspaces/${workspaceId}/chat/conversations/${world.conversation}/messages/${world.chatMessage}/proposals/${world.chatProposal}/${action}`;
    const response = await app.request(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}`, 'Idempotency-Key': `isolation-${randomUUID()}`, ...(action === 'accept' ? { 'Content-Type': 'application/json' } : {}) },
      ...(action === 'accept' ? { body: JSON.stringify({ listId: world.list, taskIndexes: [0] }) } : {}),
    });
    return { status: response.status, body: await response.text() };
  }

  it.each(['accept', 'discard'] as const)('[api:chat-proposal-isolation] %s: the foreign workspace and the one that does not exist give the same 404 without changing the database, and the own one gives 200', async (action) => {
    const own = await buildIds(aurora, 'of the proposal');
    const before = await databaseFingerprint(testDb.db.$client);

    const foreign = notFoundOf(await decide(action, strangerWorld.workspace, strangerWorld), 'foreign workspace');
    const foreignWithOwn = notFoundOf(await decide(action, strangerWorld.workspace, own), 'foreign workspace with the ids of its own');
    const missing = notFoundOf(await decide(action, MISSING_WORKSPACE, own), 'workspace that does not exist');
    expect(foreign).toEqual({ code: 'not_found', message: 'Not found.', details: { resource: 'workspace' } });
    expect(foreignWithOwn).toEqual(foreign);
    expect(missing).toEqual(foreign);
    for (const other of [strangerWorld, breezeWorld]) {
      expect(notFoundOf(await decide(action, own.workspace, { ...own, chatProposal: other.chatProposal }), 'proposal of other workspace')).toEqual({
        code: 'not_found',
        message: 'Not found.',
        details: { resource: 'chat_message' },
      });
    }
    expect(await databaseFingerprint(testDb.db.$client)).toEqual(before);

    const control = await decide(action, own.workspace, own);
    expect(control.status, control.body).toBe(200);
  });
});
