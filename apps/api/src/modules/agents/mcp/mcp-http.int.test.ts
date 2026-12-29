import {
  AddCommentToolInput,
  AddCommentToolOutput,
  AppendToDocToolInput,
  AppendToDocToolOutput,
  AttachFileToolInput,
  AttachFileToolOutput,
  BeginImportToolInput,
  BeginImportToolOutput,
  BeginDownloadToolInput,
  BeginDownloadToolOutput,
  BeginUploadToolInput,
  BeginUploadToolOutput,
  ReadAttachmentToolInput,
  ReadAttachmentToolOutput,
  LinkDocToolInput,
  LinkDocToolOutput,
  ListReferencesToolInput,
  ListReferencesToolOutput,
  UnlinkDocToolInput,
  UnlinkDocToolOutput,
  CreateDocToolInput,
  CreateDocToolOutput,
  CreateFolderToolInput,
  CreateFolderToolOutput,
  CreateListToolInput,
  CreateListToolOutput,
  CreateSpaceToolInput,
  CreateSpaceToolOutput,
  CreateTaskToolInput,
  CreateTaskToolOutput,
  DetachFileToolInput,
  DetachFileToolOutput,
  ArchiveDocToolInput,
  ArchiveDocToolOutput,
  DeleteDocToolInput,
  DeleteDocToolOutput,
  RestoreDocFromTrashToolInput,
  RestoreDocFromTrashToolOutput,
  MoveDocToolInput,
  MoveDocToolOutput,
  MoveFolderToolInput,
  MoveFolderToolOutput,
  MoveListToolInput,
  MoveListToolOutput,
  ReorderSpaceToolInput,
  ListDocVersionsToolInput,
  ListDocVersionsToolOutput,
  GetDocVersionToolInput,
  GetDocVersionToolOutput,
  ReorderSpaceToolOutput,
  RestoreDocToolInput,
  RestoreDocToolOutput,
  EditDocToolInput,
  EditDocToolOutput,
  ErrorResponse,
  FinishImportToolInput,
  SetTaskTagsToolInput,
  SetTaskTagsToolOutput,
  SetTaskFieldsToolInput,
  SetTaskFieldsToolOutput,
  UpdateChecklistToolInput,
  UpdateChecklistToolOutput,
  SetTaskParentToolInput,
  SetTaskParentToolOutput,
  LinkTasksToolInput,
  LinkTasksToolOutput,
  UnlinkTasksToolInput,
  UnlinkTasksToolOutput,
  SetTaskRecurrenceToolInput,
  SetTaskRecurrenceToolOutput,
  AddReminderToolInput,
  AddReminderToolOutput,
  RemoveReminderToolInput,
  RemoveReminderToolOutput,
  RenameDocToolInput,
  RenameDocToolOutput,
  RenameFolderToolInput,
  RenameFolderToolOutput,
  RenameListToolInput,
  RenameListToolOutput,
  RenameSpaceToolInput,
  RenameSpaceToolOutput,
  FinishImportToolOutput,
  GetListToolInput,
  GetListToolOutput,
  GetSessionToolInput,
  GetSessionToolOutput,
  FindTasksToolInput,
  FindTasksToolOutput,
  GetTaskActivityToolInput,
  GetTaskActivityToolOutput,
  GetContextToolInput,
  GetContextToolOutput,
  GetItemToolInput,
  GetPlanToolInput,
  GetPlanToolOutput,
  GetItemToolResult,
  ListActorsToolInput,
  ListActorsToolOutput,
  ListCommentsToolInput,
  ListCommentsToolOutput,
  ListDocsToolInput,
  ListDocsToolOutput,
  ListHierarchyToolInput,
  ListHierarchyToolOutput,
  ListTagsToolInput,
  ListTagsToolOutput,
  ListTasksToolInput,
  ListTasksToolOutput,
  MCP_TOOL_NAMES,
  ProposePlanToolInput,
  ProposePlanToolOutput,
  RecordImportNoteToolInput,
  RecordImportNoteToolOutput,
  SearchToolInput,
  SearchToolOutput,
  UpdateTaskToolInput,
  UpdateTaskToolOutput,
  UploadAttachmentToolInput,
  UploadAttachmentToolOutput,
} from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { createCoreFixture, grantAgentSession, issueConnection, openTestDb, revokeToken, TEST_USER_PASSWORD, type AgentGrant, type CoreFixture, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { movableClock, ORIGIN } from '../../../../test-kit/fake-core.ts';
import { connectClient, rawPost, startApi, type RunningApi } from '../../../../test-kit/mcp-kit.ts';

const clock = movableClock(new Date());
const minutesAfter = (minutes: number) => new Date(clock.now().getTime() + minutes * 60_000);

let testDb: TestDb;
let core: ApiCore;
let api: RunningApi;
let fx: CoreFixture;
let grant: AgentGrant;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  api = await startApi(core, clock);
  fx = await createCoreFixture(testDb.db, 'Workspace of the MCP over HTTP');
  grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, now: clock.now() });
});

afterAll(async () => {
  await api.close();
  await testDb.dispose();
});

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

function errorOf(reply: { body: string }) {
  return ErrorResponse.parse(JSON.parse(reply.body)).error;
}

describe('[mcp:token-auth] authentication of /mcp by MCP token', () => {
  it('[mcp:token-auth] without token: 401 with WWW-Authenticate and the error in the single format', async () => {
    const reply = await rawPost(api.port);

    expect(reply.status).toBe(401);
    expect(reply.headers['www-authenticate']).toBe(`Bearer realm="physalis-mcp", resource_metadata="http://127.0.0.1:${String(api.port)}/.well-known/oauth-protected-resource/mcp"`);
    const error = errorOf(reply);
    expect(error.code).toBe('unauthenticated');
    expect(error.traceId).toBe(reply.headers['x-trace-id']);
  });

  it('[mcp:token-auth] token the core does not know: 401 invalid_token', async () => {
    const reply = await rawPost(api.port, { headers: bearer(`psp_${'z'.repeat(43)}`) });
    expect(reply.status).toBe(401);
    expect(reply.headers['www-authenticate']).toContain('invalid_token');
  });

  it('[mcp:token-auth] valid token opens /mcp: the SDK client connects and lists the tools', async () => {
    const mcp = await connectClient(api.mcpUrl, grant.token);
    try {
      const { tools } = await mcp.client.listTools();
      expect(tools).toHaveLength(MCP_TOOL_NAMES.length);
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:token-auth] revoked token stops opening /mcp on the next request', async () => {
    const extra = await issueConnection(core, fx.ctx, { name: 'Token to revoke', scopes: [], places: [{ kind: 'workspace' }] }, clock.now());
    expect((await rawPost(api.port, { headers: bearer(extra.token) })).status).toBe(200);

    await revokeToken(core, fx.ctx, extra.connection.id, clock.now());

    expect((await rawPost(api.port, { headers: bearer(extra.token) })).status).toBe(401);
  });

  it('[mcp:token-auth] expired token stops opening /mcp when the clock passes the validity', async () => {
    const extra = await issueConnection(core, fx.ctx, { name: 'Token brief', scopes: [], places: [{ kind: 'workspace' }], expiresInDays: 30 }, clock.now());
    expect((await rawPost(api.port, { headers: bearer(extra.token) })).status).toBe(200);

    const start = clock.now();
    clock.set(minutesAfter(30 * 24 * 60 + 1));
    try {
      expect((await rawPost(api.port, { headers: bearer(extra.token) })).status).toBe(401);
    } finally {
      clock.set(start);
    }
  });

  it('[mcp:token-auth] the user session (cookie or Bearer) does not open /mcp', async () => {
    const login = await fetch(`http://127.0.0.1:${String(api.port)}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify({ email: 'dev@physalis.local', password: TEST_USER_PASSWORD }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.getSetCookie().find((header) => header.startsWith('physalis_session='));
    const sessionToken = cookie?.split(';')[0]?.slice('physalis_session='.length) ?? '';
    expect(sessionToken).not.toBe('');

    const byCookie = await rawPost(api.port, { headers: { Cookie: `physalis_session=${sessionToken}` } });
    const byBearer = await rawPost(api.port, { headers: bearer(sessionToken) });

    expect(byCookie.status).toBe(401);
    expect(byBearer.status).toBe(401);
  });

  it('[mcp:token-auth] the workspace, the actor and the token come from the token: a created task stays in the token’s workspace, authored by the agent', async () => {
    const mcp = await connectClient(api.mcpUrl, grant.token);
    try {
      const created = await mcp.call('create_task', { listId: fx.listId, title: 'Who am I', idempotencyKey: 'auth-1' });
      const id = z.object({ id: z.string() }).parse(created.structuredContent).id;
      const task = await core.getTask(fx.ctx, id);
      expect(task.workspaceId).toBe(fx.workspaceId);
      expect(task.authorActorId).toBe(fx.agentActorId);
    } finally {
      await mcp.close();
    }
  });
});

describe('[mcp:origin-and-host] DNS rebinding protection', () => {
  it('[mcp:origin-and-host] Host other than 127.0.0.1 and localhost: 403, even with a valid token', async () => {
    for (const host of ['evil.example', 'evil.example:3001', '127.0.0.1.evil.example']) {
      const reply = await rawPost(api.port, { host, headers: bearer(grant.token) });
      expect(reply.status).toBe(403);
      expect(errorOf(reply).message).toBe('Host not allowed.');
    }
  });

  it('[mcp:origin-and-host] with MCP_ALLOWED_ORIGINS empty, any Origin gives 403, even with a valid token and even the origin of ALLOWED_ORIGINS', async () => {
    for (const origin of ['https://evil.example', ORIGIN]) {
      const reply = await rawPost(api.port, { headers: { ...bearer(grant.token), Origin: origin } });
      expect(reply.status).toBe(403);
      expect(errorOf(reply).message).toBe('Origin not allowed.');
    }
  });

  it('[mcp:origin-and-host] localhost and a client without Origin (CLI) pass', async () => {
    expect((await rawPost(api.port, { host: `localhost:${String(api.port)}`, headers: bearer(grant.token) })).status).toBe(200);
    expect((await rawPost(api.port, { headers: bearer(grant.token) })).status).toBe(200);
  });

  it('[mcp:origin-and-host] Origin listed in MCP_ALLOWED_ORIGINS passes; outside the list, 403', async () => {
    const listed = await startApi(core, clock, { allowedOrigins: ['https://client.example.test'] });
    try {
      expect((await rawPost(listed.port, { headers: { ...bearer(grant.token), Origin: 'https://client.example.test' } })).status).toBe(200);
      expect((await rawPost(listed.port, { headers: { ...bearer(grant.token), Origin: ORIGIN } })).status).toBe(403);
    } finally {
      await listed.close();
    }
  });

  it('[mcp:origin-and-host] the API’s Origin rule (which requires Bearer or Origin) does not bring down /mcp: without token and without Origin, the error is 401, not 403', async () => {
    expect((await rawPost(api.port)).status).toBe(401);
  });
});

describe('[mcp:tool-list] the tools with input and output schemas', () => {
  const contracts = {
    search: [SearchToolInput, SearchToolOutput],
    get_item: [GetItemToolInput, GetItemToolResult],
    list_tasks: [ListTasksToolInput, ListTasksToolOutput],
    create_space: [CreateSpaceToolInput, CreateSpaceToolOutput],
    create_folder: [CreateFolderToolInput, CreateFolderToolOutput],
    create_list: [CreateListToolInput, CreateListToolOutput],
    create_task: [CreateTaskToolInput, CreateTaskToolOutput],
    update_task: [UpdateTaskToolInput, UpdateTaskToolOutput],
    add_comment: [AddCommentToolInput, AddCommentToolOutput],
    create_doc: [CreateDocToolInput, CreateDocToolOutput],
    append_to_doc: [AppendToDocToolInput, AppendToDocToolOutput],
    get_context: [GetContextToolInput, GetContextToolOutput],
    propose_plan: [ProposePlanToolInput, ProposePlanToolOutput],
    get_plan: [GetPlanToolInput, GetPlanToolOutput],
    begin_import: [BeginImportToolInput, BeginImportToolOutput],
    record_import_note: [RecordImportNoteToolInput, RecordImportNoteToolOutput],
    finish_import: [FinishImportToolInput, FinishImportToolOutput],
    set_task_tags: [SetTaskTagsToolInput, SetTaskTagsToolOutput],
    set_task_fields: [SetTaskFieldsToolInput, SetTaskFieldsToolOutput],
    update_checklist: [UpdateChecklistToolInput, UpdateChecklistToolOutput],
    set_task_parent: [SetTaskParentToolInput, SetTaskParentToolOutput],
    get_session: [GetSessionToolInput, GetSessionToolOutput],
    list_hierarchy: [ListHierarchyToolInput, ListHierarchyToolOutput],
    list_actors: [ListActorsToolInput, ListActorsToolOutput],
    list_tags: [ListTagsToolInput, ListTagsToolOutput],
    get_list: [GetListToolInput, GetListToolOutput],
    list_docs: [ListDocsToolInput, ListDocsToolOutput],
    list_comments: [ListCommentsToolInput, ListCommentsToolOutput],
    get_task_activity: [GetTaskActivityToolInput, GetTaskActivityToolOutput],
    link_tasks: [LinkTasksToolInput, LinkTasksToolOutput],
    unlink_tasks: [UnlinkTasksToolInput, UnlinkTasksToolOutput],
    set_task_recurrence: [SetTaskRecurrenceToolInput, SetTaskRecurrenceToolOutput],
    add_reminder: [AddReminderToolInput, AddReminderToolOutput],
    remove_reminder: [RemoveReminderToolInput, RemoveReminderToolOutput],
    find_tasks: [FindTasksToolInput, FindTasksToolOutput],
    rename_space: [RenameSpaceToolInput, RenameSpaceToolOutput],
    rename_folder: [RenameFolderToolInput, RenameFolderToolOutput],
    rename_list: [RenameListToolInput, RenameListToolOutput],
    rename_doc: [RenameDocToolInput, RenameDocToolOutput],
    attach_file: [AttachFileToolInput, AttachFileToolOutput],
    detach_file: [DetachFileToolInput, DetachFileToolOutput],
    upload_attachment: [UploadAttachmentToolInput, UploadAttachmentToolOutput],
    begin_upload: [BeginUploadToolInput, BeginUploadToolOutput],
    edit_doc: [EditDocToolInput, EditDocToolOutput],
    archive_doc: [ArchiveDocToolInput, ArchiveDocToolOutput],
    delete_doc: [DeleteDocToolInput, DeleteDocToolOutput],
    restore_doc: [RestoreDocToolInput, RestoreDocToolOutput],
    restore_doc_from_trash: [RestoreDocFromTrashToolInput, RestoreDocFromTrashToolOutput],
    move_folder: [MoveFolderToolInput, MoveFolderToolOutput],
    move_list: [MoveListToolInput, MoveListToolOutput],
    move_doc: [MoveDocToolInput, MoveDocToolOutput],
    reorder_space: [ReorderSpaceToolInput, ReorderSpaceToolOutput],
    list_doc_versions: [ListDocVersionsToolInput, ListDocVersionsToolOutput],
    get_doc_version: [GetDocVersionToolInput, GetDocVersionToolOutput],
    begin_download: [BeginDownloadToolInput, BeginDownloadToolOutput],
    read_attachment: [ReadAttachmentToolInput, ReadAttachmentToolOutput],
    link_doc: [LinkDocToolInput, LinkDocToolOutput],
    unlink_doc: [UnlinkDocToolInput, UnlinkDocToolOutput],
    list_references: [ListReferencesToolInput, ListReferencesToolOutput],
  } as const;

  it('[mcp:tool-list] the client reads exactly the contract’s tools, in order, with each one’s contract schema', async () => {
    const mcp = await connectClient(api.mcpUrl, grant.token);
    try {
      const { tools } = await mcp.client.listTools();

      expect(tools.map((tool) => tool.name)).toEqual([...MCP_TOOL_NAMES]);
      for (const tool of tools) {
        const [input, output] = contracts[z.enum(MCP_TOOL_NAMES).parse(tool.name)];
        const { $schema: inputDialect, ...inputSchema } = z.toJSONSchema(input, { io: 'input' });
        const variants = output instanceof z.ZodUnion ? output.options : [output];
        const { $schema: outputDialect, ...outputSchema } = z.toJSONSchema(z.union([...variants, ErrorResponse]), { io: 'output' });
        expect(inputDialect).toBeDefined();
        expect(outputDialect).toBeDefined();
        expect(tool.inputSchema).toMatchObject(inputSchema);
        expect(tool.outputSchema).toMatchObject(outputSchema);
        expect(tool.description).toMatch(/^(?=.*\b(?:the|of|and)\b)(?:[^"ãçõéêáíóú]|"[^"]*")*$/is);
        expect(tool.title?.length).toBeGreaterThan(3);
      }
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:tool-list] the writes say which permission of the connection they require; the reads, that they are always allowed', async () => {
    const mcp = await connectClient(api.mcpUrl, grant.token);
    try {
      const { tools } = await mcp.client.listTools();
      for (const tool of tools) {
        const reads = tool.annotations?.readOnlyHint === true;
        if (reads) expect(tool.description, tool.name).toContain('Read: always allowed');
        else expect(tool.description, tool.name).toMatch(/\b(?:tasks|attachments|docs|structure):(?:write|archive) permission\b/);
      }
      expect(tools.filter((tool) => tool.annotations?.readOnlyHint === true).map((tool) => tool.name)).toEqual([
        'search',
        'get_item',
        'list_tasks',
        'get_context',
        'get_plan',
        'get_session',
        'list_hierarchy',
        'list_actors',
        'list_tags',
        'get_list',
        'list_docs',
        'list_comments',
        'get_task_activity',
        'find_tasks',
        'list_doc_versions',
        'get_doc_version',
        'begin_download',
        'read_attachment',
        'list_references',
      ]);
    } finally {
      await mcp.close();
    }
  });
});
