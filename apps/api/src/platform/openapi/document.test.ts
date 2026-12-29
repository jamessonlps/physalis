import { OpenAPIHono, createRoute } from '@hono/zod-openapi';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createOpenApiDocument, DOCUMENT_DEPS } from './document.ts';
import { checkOpenApi, describeDifference, renderOpenApi, sortOpenApi } from './file.ts';

const STORED = new URL('../../../openapi.json', import.meta.url);
const UPLOAD = 'POST /workspaces/{workspaceId}/files';
const AI_PREVIEWS: readonly string[] = [
  'POST /workspaces/{workspaceId}/tasks/{task}/ai/description',
  'POST /workspaces/{workspaceId}/tasks/{task}/ai/subtasks',
  'POST /workspaces/{workspaceId}/lists/{listId}/ai/filter',
];

const CHAT_STREAMS: readonly string[] = [
  'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages',
  'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/retry',
  'POST /workspaces/{workspaceId}/chat/messages',
];

describe('generated and stored OpenAPI', () => {
  it('the generated document is OpenAPI 3.1 with all the routes', () => {
    const document = createOpenApiDocument();

    expect(document.openapi).toBe('3.1.0');
    expect(Object.entries(document.paths ?? {}).flatMap(([path, item]) => Object.keys(item).map((method) => `${method.toUpperCase()} ${path}`)).sort()).toEqual([
      'DELETE /workspaces/{workspaceId}/ai/providers/{provider}/credential',
      'DELETE /workspaces/{workspaceId}/chat/conversations/{conversationId}',
      'DELETE /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/rating',
      'DELETE /workspaces/{workspaceId}/checklists/{checklistId}',
      'DELETE /workspaces/{workspaceId}/checklists/{checklistId}/items/{itemId}',
      'DELETE /workspaces/{workspaceId}/connections/{connectionId}',
      'DELETE /workspaces/{workspaceId}/docs/{doc}',
      'DELETE /workspaces/{workspaceId}/favorites/lists/{listId}',
      'DELETE /workspaces/{workspaceId}/favorites/tasks/{task}',
      'DELETE /workspaces/{workspaceId}/fields/{fieldId}',
      'DELETE /workspaces/{workspaceId}/files/{fileId}',
      'DELETE /workspaces/{workspaceId}/github/credential',
      'DELETE /workspaces/{workspaceId}/items/{ownerId}/attachments/{attachmentId}',
      'DELETE /workspaces/{workspaceId}/lists/{listId}/statuses/{statusId}',
      'DELETE /workspaces/{workspaceId}/lists/{listId}/views/{viewId}',
      'DELETE /workspaces/{workspaceId}/reminders/{reminderId}',
      'DELETE /workspaces/{workspaceId}/tags/{tagId}',
      'DELETE /workspaces/{workspaceId}/tasks/{task}',
      'DELETE /workspaces/{workspaceId}/tasks/{task}/comments/{commentId}',
      'DELETE /workspaces/{workspaceId}/tasks/{task}/docs/{linkId}',
      'DELETE /workspaces/{workspaceId}/tasks/{task}/links/{linkId}',
      'DELETE /workspaces/{workspaceId}/tasks/{task}/pull-requests/{pullRequestId}',
      'DELETE /workspaces/{workspaceId}/trash/docs/{doc}',
      'DELETE /workspaces/{workspaceId}/trash/{task}',
      'GET /auth/first-access',
      'GET /auth/google/callback',
      'GET /auth/google/start',
      'GET /auth/providers',
      'GET /events',
      'GET /health',
      'GET /health/live',
      'GET /health/ready',
      'GET /me',
      'GET /workspaces/{workspaceId}/actors',
      'GET /workspaces/{workspaceId}/agent-sessions',
      'GET /workspaces/{workspaceId}/agent-sessions/{sessionId}',
      'GET /workspaces/{workspaceId}/agent-sessions/{sessionId}/undo',
      'GET /workspaces/{workspaceId}/agent-sessions/{sessionId}/writes',
      'GET /workspaces/{workspaceId}/ai/policies',
      'GET /workspaces/{workspaceId}/ai/providers',
      'GET /workspaces/{workspaceId}/archived-docs',
      'GET /workspaces/{workspaceId}/archived-tasks',
      'GET /workspaces/{workspaceId}/backup',
      'GET /workspaces/{workspaceId}/backup/folders',
      'GET /workspaces/{workspaceId}/chat/context-options',
      'GET /workspaces/{workspaceId}/chat/conversations',
      'GET /workspaces/{workspaceId}/chat/conversations/{conversationId}',
      'GET /workspaces/{workspaceId}/chat/conversations/{conversationId}/export',
      'GET /workspaces/{workspaceId}/chat/conversations/{conversationId}/usage',
      'GET /workspaces/{workspaceId}/connections',
      'GET /workspaces/{workspaceId}/connections/{connectionId}',
      'GET /workspaces/{workspaceId}/docs',
      'GET /workspaces/{workspaceId}/docs/{doc}',
      'GET /workspaces/{workspaceId}/docs/{doc}/references',
      'GET /workspaces/{workspaceId}/docs/{doc}/restores/{operationId}',
      'GET /workspaces/{workspaceId}/docs/{doc}/versions',
      'GET /workspaces/{workspaceId}/docs/{doc}/versions/{versionId}',
      'GET /workspaces/{workspaceId}/favorites',
      'GET /workspaces/{workspaceId}/fields',
      'GET /workspaces/{workspaceId}/files/{fileId}/content',
      'GET /workspaces/{workspaceId}/github',
      'GET /workspaces/{workspaceId}/golden-review',
      'GET /workspaces/{workspaceId}/hierarchy',
      'GET /workspaces/{workspaceId}/imports/latest',
      'GET /workspaces/{workspaceId}/items/{ownerId}/attachments',
      'GET /workspaces/{workspaceId}/lists/{listId}/statuses',
      'GET /workspaces/{workspaceId}/lists/{listId}/tasks',
      'GET /workspaces/{workspaceId}/lists/{listId}/views',
      'GET /workspaces/{workspaceId}/mention-candidates',
      'GET /workspaces/{workspaceId}/my-work',
      'GET /workspaces/{workspaceId}/notifications',
      'GET /workspaces/{workspaceId}/notifications/unread-count',
      'GET /workspaces/{workspaceId}/oauth/requests/{requestId}',
      'GET /workspaces/{workspaceId}/plans',
      'GET /workspaces/{workspaceId}/plans/{planId}',
      'GET /workspaces/{workspaceId}/search',
      'GET /workspaces/{workspaceId}/search/tasks',
      'GET /workspaces/{workspaceId}/tags',
      'GET /workspaces/{workspaceId}/tasks/{task}',
      'GET /workspaces/{workspaceId}/tasks/{task}/activity',
      'GET /workspaces/{workspaceId}/tasks/{task}/checklists',
      'GET /workspaces/{workspaceId}/tasks/{task}/comments',
      'GET /workspaces/{workspaceId}/tasks/{task}/docs',
      'GET /workspaces/{workspaceId}/tasks/{task}/fields',
      'GET /workspaces/{workspaceId}/tasks/{task}/link-candidates',
      'GET /workspaces/{workspaceId}/tasks/{task}/links',
      'GET /workspaces/{workspaceId}/tasks/{task}/pull-requests',
      'GET /workspaces/{workspaceId}/tasks/{task}/recurrence',
      'GET /workspaces/{workspaceId}/tasks/{task}/reminders',
      'GET /workspaces/{workspaceId}/tasks/{task}/subtasks',
      'GET /workspaces/{workspaceId}/tasks/{task}/tags',
      'GET /workspaces/{workspaceId}/trash',
      'PATCH /me',
      'PATCH /workspaces/{workspaceId}/chat/conversations/{conversationId}',
      'PATCH /workspaces/{workspaceId}/checklists/{checklistId}',
      'PATCH /workspaces/{workspaceId}/checklists/{checklistId}/items/{itemId}',
      'PATCH /workspaces/{workspaceId}/connections/{connectionId}',
      'PATCH /workspaces/{workspaceId}/docs/{doc}',
      'PATCH /workspaces/{workspaceId}/fields/{fieldId}',
      'PATCH /workspaces/{workspaceId}/folders/{folderId}',
      'PATCH /workspaces/{workspaceId}/lists/{listId}',
      'PATCH /workspaces/{workspaceId}/lists/{listId}/statuses/{statusId}',
      'PATCH /workspaces/{workspaceId}/lists/{listId}/views/{viewId}',
      'PATCH /workspaces/{workspaceId}/spaces/{spaceId}',
      'PATCH /workspaces/{workspaceId}/tags/{tagId}',
      'PATCH /workspaces/{workspaceId}/tasks/{task}',
      'PATCH /workspaces/{workspaceId}/tasks/{task}/comments/{commentId}',
      'PATCH /workspaces/{workspaceId}/tasks/{task}/fields',
      'POST /auth/first-access',
      'POST /auth/login',
      'POST /auth/logout',
      'POST /auth/password',
      'POST /workspaces/{workspaceId}/agent-sessions/{sessionId}/undo',
      'POST /workspaces/{workspaceId}/backup/destination/validation',
      'POST /workspaces/{workspaceId}/chat/conversations',
      'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages',
      'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/doc-actions/{actionId}/undo',
      'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/doc-edits/{editId}/undo',
      'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/edits/{editId}/undo',
      'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/proposals/{proposalId}/accept',
      'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/proposals/{proposalId}/discard',
      'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/structure-actions/{actionId}/undo',
      'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/retry',
      'POST /workspaces/{workspaceId}/chat/messages',
      'POST /workspaces/{workspaceId}/checklists/{checklistId}/items',
      'POST /workspaces/{workspaceId}/connections',
      'POST /workspaces/{workspaceId}/docs',
      'POST /workspaces/{workspaceId}/docs/{doc}/archive',
      'POST /workspaces/{workspaceId}/docs/{doc}/move',
      'POST /workspaces/{workspaceId}/docs/{doc}/restore',
      'POST /workspaces/{workspaceId}/docs/{doc}/restore-from-trash',
      'POST /workspaces/{workspaceId}/docs/{doc}/versions/{versionId}/restore',
      'POST /workspaces/{workspaceId}/fields',
      'POST /workspaces/{workspaceId}/files',
      'POST /workspaces/{workspaceId}/folders',
      'POST /workspaces/{workspaceId}/folders/{folderId}/move',
      'POST /workspaces/{workspaceId}/golden-review/{candidateId}/decision',
      'POST /workspaces/{workspaceId}/import-notes/{noteId}/retry',
      'POST /workspaces/{workspaceId}/imports/{importId}/retry-failed',
      'POST /workspaces/{workspaceId}/items/{ownerId}/attachments',
      'POST /workspaces/{workspaceId}/lists',
      'POST /workspaces/{workspaceId}/lists/{listId}/ai/filter',
      'POST /workspaces/{workspaceId}/lists/{listId}/move',
      'POST /workspaces/{workspaceId}/lists/{listId}/statuses',
      'POST /workspaces/{workspaceId}/lists/{listId}/statuses/{statusId}/reorder',
      'POST /workspaces/{workspaceId}/lists/{listId}/views',
      'POST /workspaces/{workspaceId}/notifications/read-all',
      'POST /workspaces/{workspaceId}/notifications/{notificationId}/read',
      'POST /workspaces/{workspaceId}/oauth/requests/{requestId}/approve',
      'POST /workspaces/{workspaceId}/oauth/requests/{requestId}/deny',
      'POST /workspaces/{workspaceId}/plans/{planId}/approve',
      'POST /workspaces/{workspaceId}/plans/{planId}/reject',
      'POST /workspaces/{workspaceId}/reminders/{reminderId}/retry',
      'POST /workspaces/{workspaceId}/spaces',
      'POST /workspaces/{workspaceId}/spaces/{spaceId}/reorder',
      'POST /workspaces/{workspaceId}/tags',
      'POST /workspaces/{workspaceId}/tasks',
      'POST /workspaces/{workspaceId}/tasks/archive',
      'POST /workspaces/{workspaceId}/tasks/bulk',
      'POST /workspaces/{workspaceId}/tasks/bulk/undo',
      'POST /workspaces/{workspaceId}/tasks/move',
      'POST /workspaces/{workspaceId}/tasks/move/undo',
      'POST /workspaces/{workspaceId}/tasks/restore',
      'POST /workspaces/{workspaceId}/tasks/{task}/ai/description',
      'POST /workspaces/{workspaceId}/tasks/{task}/ai/subtasks',
      'POST /workspaces/{workspaceId}/tasks/{task}/checklists',
      'POST /workspaces/{workspaceId}/tasks/{task}/comments',
      'POST /workspaces/{workspaceId}/tasks/{task}/docs',
      'POST /workspaces/{workspaceId}/tasks/{task}/links',
      'POST /workspaces/{workspaceId}/tasks/{task}/notifications/read',
      'POST /workspaces/{workspaceId}/tasks/{task}/parent',
      'POST /workspaces/{workspaceId}/tasks/{task}/pull-requests',
      'POST /workspaces/{workspaceId}/tasks/{task}/reminders',
      'POST /workspaces/{workspaceId}/tasks/{task}/reorder',
      'POST /workspaces/{workspaceId}/tasks/{task}/restore-from-trash',
      'PUT /workspaces/{workspaceId}/ai/app-models',
      'PUT /workspaces/{workspaceId}/ai/brain-abilities',
      'PUT /workspaces/{workspaceId}/ai/providers/{provider}/credential',
      'PUT /workspaces/{workspaceId}/backup/destination',
      'PUT /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/rating',
      'PUT /workspaces/{workspaceId}/checklists/{checklistId}/items/order',
      'PUT /workspaces/{workspaceId}/favorites/lists/{listId}',
      'PUT /workspaces/{workspaceId}/favorites/tasks/{task}',
      'PUT /workspaces/{workspaceId}/github/credential',
      'PUT /workspaces/{workspaceId}/lists/{listId}/origin-views',
      'PUT /workspaces/{workspaceId}/lists/{listId}/statuses',
      'PUT /workspaces/{workspaceId}/spaces/{spaceId}/ai-policy',
      'PUT /workspaces/{workspaceId}/tasks/{task}/recurrence',
      'PUT /workspaces/{workspaceId}/tasks/{task}/tags',
    ]);
  });

  it('login documents the 429 with the Retry-After header, and each workspace of /me has the actor required (object or null)', () => {
    const document = createOpenApiDocument();
    const login = z.object({ responses: z.record(z.string(), z.unknown()) }).parse(document.paths?.['/auth/login']?.post);
    const limited = z.object({ headers: z.record(z.string(), z.object({ required: z.boolean().optional() })) }).parse(login.responses['429']);
    const summary = z
      .object({ required: z.array(z.string()), properties: z.object({ actor: z.object({ type: z.array(z.string()) }) }) })
      .parse(document.components?.schemas?.['WorkspaceSummary']);

    expect(limited.headers['Retry-After']?.required).toBe(true);
    expect(summary.required).toEqual(['id', 'name', 'role', 'actor']);
    expect(summary.properties.actor.type).toEqual(['object', 'null']);
  });

  it('[api:last-changed-by] the task, the list row and the search result document updatedByActorId as required (actor or null), and the activity and the session', () => {
    const document = createOpenApiDocument();
    const schemas = z.record(z.string(), z.unknown()).parse(document.components?.schemas);
    const Nullable = z.object({ type: z.array(z.string()) });
    const withField = (field: string) =>
      z.object({ required: z.array(z.string()), properties: z.record(z.string(), z.unknown()) }).transform((schema) => ({ required: schema.required.includes(field), property: schema.properties[field] }));

    for (const name of ['TaskOutput', 'TaskSummary']) {
      const field = withField('updatedByActorId').parse(schemas[name]);
      expect(field.required, name).toBe(true);
      expect(Nullable.parse(field.property).type, name).toEqual(['string', 'null']);
    }
    const hits = z.object({ properties: z.object({ items: z.object({ items: withField('updatedByActorId') }) }) }).parse(schemas['SearchTasksOutput']);
    expect(hits.properties.items.items.required).toBe(true);
    const entries = z.object({ properties: z.object({ items: z.object({ items: withField('session') }) }) }).parse(schemas['ListTaskActivityOutput']);
    expect(entries.properties.items.items.required).toBe(true);
    expect(Nullable.parse(entries.properties.items.items.property).type).toEqual(['object', 'null']);
  });

  it('[api:hybrid-search] the hybrid search documents the repeatable filters, the kind, and the page with degraded and layers required', () => {
    const document = createOpenApiDocument();
    const schemas = z.record(z.string(), z.unknown()).parse(document.components?.schemas);
    const search = z.object({ parameters: z.array(z.object({ name: z.string(), in: z.string(), required: z.boolean().optional() })) }).parse(document.paths?.['/workspaces/{workspaceId}/search']?.get);
    expect(search.parameters.filter((parameter) => parameter.in === 'query').map((parameter) => [parameter.name, parameter.required ?? false])).toEqual([
      ['q', true],
      ['limit', false],
      ['cursor', false],
      ['kind', false],
      ['list', false],
      ['statusGroup', false],
      ['updatedFrom', false],
      ['updatedTo', false],
    ]);
    expect(z.object({ required: z.array(z.string()) }).parse(schemas['SearchPage']).required).toEqual(['items', 'nextCursor', 'degraded', 'layers']);
  });

  it('[api:full-search-and-pagination] the search documents the cursor, the nextCursor and each summary field as required', () => {
    const document = createOpenApiDocument();
    const schemas = z.record(z.string(), z.unknown()).parse(document.components?.schemas);
    const search = z.object({ parameters: z.array(z.object({ name: z.string(), in: z.string(), required: z.boolean().optional() })) }).parse(document.paths?.['/workspaces/{workspaceId}/search/tasks']?.get);
    const output = z
      .object({ required: z.array(z.string()), properties: z.object({ items: z.object({ items: z.object({ required: z.array(z.string()), properties: z.record(z.string(), z.unknown()) }) }) }) })
      .parse(schemas['SearchTasksOutput']);

    expect(search.parameters.filter((parameter) => parameter.in === 'query').map((parameter) => [parameter.name, parameter.required ?? false])).toEqual([
      ['q', true],
      ['limit', false],
      ['cursor', false],
      ['list', false],
      ['statusGroup', false],
      ['updatedFrom', false],
      ['updatedTo', false],
    ]);
    expect(output.required).toEqual(['items', 'nextCursor']);
    const fields = ['statusGroup', 'priority', 'taskType', 'startDate', 'dueDate', 'assigneeActorId', 'estimateMinutes', 'revision', 'updatedAt', 'subtasks', 'score', 'snippet'];
    for (const field of fields) {
      expect(output.properties.items.items.required, field).toContain(field);
      expect(Object.keys(output.properties.items.items.properties), field).toContain(field);
    }
    expect(Object.keys(output.properties.items.items.properties)).not.toContain('position');
  });

  it('[api:session-writes] the session\'s writes document the cursor, the limit, the nextCursor and the target with its place; the agent (403) and the missing session (404) are among the responses', () => {
    const document = createOpenApiDocument();
    const schemas = z.record(z.string(), z.unknown()).parse(document.components?.schemas);
    const writes = z
      .object({ parameters: z.array(z.object({ name: z.string(), in: z.string() })), responses: z.record(z.string(), z.unknown()) })
      .parse(document.paths?.['/workspaces/{workspaceId}/agent-sessions/{sessionId}/writes']?.get);
    const output = z
      .object({
        required: z.array(z.string()),
        properties: z.object({ items: z.object({ items: z.object({ required: z.array(z.string()), properties: z.record(z.string(), z.unknown()) }) }) }),
      })
      .parse(schemas['ListSessionWritesOutput']);

    expect(writes.parameters.filter((parameter) => parameter.in === 'query').map((parameter) => parameter.name)).toEqual(['cursor', 'limit']);
    expect(Object.keys(writes.responses)).toEqual(expect.arrayContaining(['200', '401', '403', '404', '422']));
    expect(output.required).toEqual(['items', 'nextCursor', 'totals']);
    expect(output.properties.items.items.required).toEqual(['id', 'operation', 'createdAt', 'target', 'changes', 'move']);
    expect(output.properties.items.items.properties['target']).toMatchObject({
      required: ['kind', 'id', 'ref', 'name', 'spaceId', 'folderId', 'listId'],
    });
  });

  it('the task\'s PATCH documents the Idempotency-Key, the UUID id (without ref) and the body without the taskId', () => {
    const document = createOpenApiDocument();
    const patch = document.paths?.['/workspaces/{workspaceId}/tasks/{task}']?.patch;
    const parameters = z.array(z.object({ name: z.string(), in: z.string(), required: z.boolean().optional(), schema: z.object({ format: z.string().optional() }) })).parse(patch?.parameters);
    const body = z.object({ properties: z.record(z.string(), z.unknown()), required: z.array(z.string()) }).parse(document.components?.schemas?.['UpdateTaskBody']);

    expect(parameters.find((parameter) => parameter.in === 'header')).toMatchObject({ name: 'idempotency-key', required: true });
    expect(parameters.find((parameter) => parameter.name === 'task')?.schema.format).toBe('uuid');
    expect(Object.keys(body.properties)).toEqual(['expectedRevision', 'changes']);
    expect(body.required).toEqual(['expectedRevision', 'changes']);
  });

  it('the reordering documents the Idempotency-Key, the id or the ref in the route, the body without the taskId and the order conflict', () => {
    const document = createOpenApiDocument();
    const reorder = document.paths?.['/workspaces/{workspaceId}/tasks/{task}/reorder']?.post;
    const parameters = z.array(z.object({ name: z.string(), in: z.string(), required: z.boolean().optional(), schema: z.object({ format: z.string().optional() }) })).parse(reorder?.parameters);
    const body = z.object({ properties: z.record(z.string(), z.unknown()), required: z.array(z.string()) }).parse(document.components?.schemas?.['ReorderTaskBody']);

    expect(parameters.find((parameter) => parameter.in === 'header')).toMatchObject({ name: 'idempotency-key', required: true });
    expect(parameters.find((parameter) => parameter.name === 'task')?.schema.format).toBeUndefined();
    expect(Object.keys(body.properties)).toEqual(['expectedRevision', 'statusId', 'beforeTaskId', 'afterTaskId']);
    expect(body.required).toEqual(['expectedRevision', 'beforeTaskId', 'afterTaskId']);
    expect(reorder?.description).toContain('details.reason: order');
  });

  it('every workspace write (POST, DELETE and PATCH) documents the required Idempotency-Key, and only the connection creation and the OAuth approval and refusal (which carry a code or a state) document Cache-Control: no-store', () => {
    const document = createOpenApiDocument();
    const missing: string[] = [];
    const noStore: string[] = [];
    const Operation = z.object({
      parameters: z.array(z.object({ name: z.string(), in: z.string(), required: z.boolean().optional() })).optional(),
      responses: z.record(z.string(), z.object({ headers: z.record(z.string(), z.unknown()).optional() })),
    });
    const paths = z.record(z.string(), z.record(z.string(), Operation)).parse(document.paths);
    for (const [path, item] of Object.entries(paths)) {
      for (const [method, operation] of Object.entries(item)) {
        if (!path.startsWith('/workspaces/') || !['post', 'delete', 'patch'].includes(method)) continue;
        const key = `${method.toUpperCase()} ${path}`;
        if (key === UPLOAD) {
          if (Object.values(operation.responses).some((response) => response.headers?.['Cache-Control'] !== undefined)) noStore.push(key);
          continue;
        }
        const header = (operation.parameters ?? []).find((parameter) => parameter.in === 'header' && parameter.name === 'idempotency-key');
        if (AI_PREVIEWS.includes(key) || CHAT_STREAMS.includes(key)) {
          expect(header, key).toBeUndefined();
          continue;
        }
        if (header?.required !== true) missing.push(key);
        if (Object.values(operation.responses).some((response) => response.headers?.['Cache-Control'] !== undefined)) noStore.push(key);
      }
    }

    expect(missing).toEqual([]);
    expect(noStore).toEqual([
      'POST /workspaces/{workspaceId}/connections',
      'POST /workspaces/{workspaceId}/oauth/requests/{requestId}/approve',
      'POST /workspaces/{workspaceId}/oauth/requests/{requestId}/deny',
    ]);
  });

  it('[api:attachment-upload] the upload documents the raw body in application/octet-stream, without Idempotency-Key, and the 413 and 503 errors; the download documents the bytes and the errors', () => {
    const Operation = z.object({
      description: z.string().optional(),
      parameters: z.array(z.object({ name: z.string() })).optional(),
      requestBody: z.object({ content: z.record(z.string(), z.unknown()) }).optional(),
      responses: z.record(z.string(), z.object({ content: z.record(z.string(), z.unknown()).optional() })),
    });
    const paths = z.record(z.string(), z.record(z.string(), Operation)).parse(createOpenApiDocument().paths);
    const upload = paths['/workspaces/{workspaceId}/files']?.['post'];
    const download = paths['/workspaces/{workspaceId}/files/{fileId}/content']?.['get'];

    expect(Object.keys(upload?.requestBody?.content ?? {})).toEqual(['application/octet-stream']);
    const names = (upload?.parameters ?? []).map((parameter) => parameter.name);
    expect(names).toContain('name');
    expect(names).not.toContain('idempotency-key');
    expect(Object.keys(upload?.responses ?? {}).sort()).toEqual(['201', '401', '403', '404', '413', '422', '500', '503']);
    expect(upload?.description).toContain('It takes no `Idempotency-Key`');
    expect(Object.keys(download?.responses ?? {}).sort()).toEqual(['200', '401', '403', '404', '422', '500', '503']);
    expect(Object.keys(download?.responses['200']?.content ?? {})).toEqual(['application/octet-stream']);
  });

  it('the connection creation documents that the text appears only in the first response, and that the repetition comes without it', () => {
    const document = createOpenApiDocument();
    const description = document.paths?.['/workspaces/{workspaceId}/connections']?.post?.description ?? '';

    expect(description).toContain('only once');
    expect(description).toContain('without the `token` field');
    expect(description).toContain('revokes the connection and creates another');
  });

  it('generating twice gives the same bytes, formatted with 2 spaces and a newline at the end', () => {
    const first = renderOpenApi(createOpenApiDocument());
    const second = renderOpenApi(createOpenApiDocument());

    expect(second).toBe(first);
    expect(first.endsWith('}\n')).toBe(true);
    expect(first.split('\n')[1]).toMatch(/^ {2}"\w+"/);
  });

  it('the stored apps/api/openapi.json is equal to the one generated now', () => {
    const result = checkOpenApi(readFileSync(STORED, 'utf8'), createOpenApiDocument());

    expect(result).toEqual({ ok: true });
  });

  it('a file different from the generated one fails, showing the lines that change (- stored, + generated)', () => {
    const document = { openapi: '3.1.0', info: { title: 'API', version: '2' }, paths: {} };
    const stored = renderOpenApi({ openapi: '3.1.0', info: { title: 'API', version: '1' }, paths: {} });

    const result = checkOpenApi(stored, document);

    expect(result.ok).toBe(false);
    const report = result.ok ? '' : result.report;
    expect(report).toContain('-     "version": "1"');
    expect(report).toContain('+     "version": "2"');
    expect(report).toContain('openapi:generate');
    expect(report).not.toContain('"title"');
  });

  it('the diff shows added and removed lines, without repeating what did not change', () => {
    const difference = describeDifference('a\nb\nc\n', 'a\nc\nd\n');

    expect(difference).toBe('- b\n+ d');
  });

  it('the core and the clock used only to generate the document fail loudly if anyone calls them', async () => {
    await expect(DOCUMENT_DEPS.core.authenticate('token', new Date())).rejects.toThrow('the core is not used when generating the OpenAPI');
    expect(() => DOCUMENT_DEPS.clock.now()).toThrow('the clock is not used when generating the OpenAPI');
  });

  it('without the stored file, the check fails saying how to generate it', () => {
    const result = checkOpenApi(undefined, { openapi: '3.1.0' });

    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.report).toContain('openapi:generate');
  });
  it('[api:openapi-sorted] the same routes and components registered in another order render the same bytes, in the canonical order', () => {
    const Alpha = z.object({ a: z.string(), b: z.number() }).openapi('Alpha');
    const Zulu = z.object({ z: z.string() }).openapi('Zulu');
    const route = (method: 'get' | 'post' | 'put' | 'delete' | 'patch', path: string, schema: typeof Alpha | typeof Zulu) =>
      createRoute({
        method,
        path,
        responses: { 200: { description: 'ok', content: { 'application/json': { schema } } } },
      });
    const routes = [
      route('post', '/beta', Alpha),
      route('delete', '/beta', Zulu),
      route('get', '/beta', Alpha),
      route('patch', '/alpha', Zulu),
      route('put', '/alpha', Alpha),
      route('get', '/alpha', Zulu),
    ];
    const render = (ordered: readonly (typeof routes)[number][], tags: readonly string[], schemes: readonly string[]) => {
      const app = new OpenAPIHono();
      for (const scheme of schemes) app.openAPIRegistry.registerComponent('securitySchemes', scheme, { type: 'http', scheme: 'bearer' });
      for (const item of ordered) app.openapi(item, (c) => c.json({ a: '', b: 0, z: '' }, 200));
      return renderOpenApi(app.getOpenAPI31Document({ openapi: '3.1.0', info: { title: 'T', version: '1' }, tags: tags.map((name) => ({ name })) }));
    };

    const first = render(routes, ['Zeta', 'Alpha', 'Mid'], ['zeta', 'alpha']);
    const second = render([...routes].reverse(), ['Mid', 'Zeta', 'Alpha'], ['alpha', 'zeta']);

    expect(second).toBe(first);
    const parsed: unknown = JSON.parse(first);
    const sections = z.record(z.string(), z.record(z.string(), z.unknown()));
    const document = z.object({ paths: sections, components: sections, tags: z.array(z.object({ name: z.string() })) }).parse(parsed);
    expect(Object.keys(document.paths)).toEqual(['/alpha', '/beta']);
    expect(Object.keys(document.paths['/alpha'] ?? {})).toEqual(['get', 'put', 'patch']);
    expect(Object.keys(document.paths['/beta'] ?? {})).toEqual(['get', 'post', 'delete']);
    expect(Object.keys(document.components)).toEqual(['parameters', 'schemas', 'securitySchemes']);
    expect(Object.keys(document.components['schemas'] ?? {})).toEqual(['Alpha', 'Zulu']);
    expect(Object.keys(document.components['securitySchemes'] ?? {})).toEqual(['alpha', 'zeta']);
    expect(document.tags.map((tag) => tag.name)).toEqual(['Alpha', 'Mid', 'Zeta']);
  });

  it('[api:openapi-sorted] the order inside a schema and the arrays are left as they are', () => {
    const sorted = sortOpenApi({
      paths: { '/b': { get: { parameters: [{ name: 'z' }, { name: 'a' }] } }, '/a': {} },
      components: { schemas: { S: { type: 'object', required: ['z', 'a'], properties: { z: {}, a: {} }, enum: ['y', 'x'] } } },
    });

    expect(JSON.stringify(sorted)).toBe(
      JSON.stringify({
        paths: { '/a': {}, '/b': { get: { parameters: [{ name: 'z' }, { name: 'a' }] } } },
        components: { schemas: { S: { type: 'object', required: ['z', 'a'], properties: { z: {}, a: {} }, enum: ['y', 'x'] } } },
      }),
    );
  });

  it('[api:openapi-sorted] keys of a path item that are not methods go after the methods, by name', () => {
    const sorted = sortOpenApi({
      paths: { '/a': { 'x-foo': 1, summary: 's', trace: {}, parameters: [], post: {}, get: {} } },
    });

    expect(JSON.stringify(sorted)).toBe(
      JSON.stringify({ paths: { '/a': { get: {}, post: {}, trace: {}, parameters: [], summary: 's', 'x-foo': 1 } } }),
    );
  });

  it('[api:openapi-sorted] tags with the same name keep their relative order', () => {
    const sorted = sortOpenApi({ tags: [{ name: 'b', description: '1' }, { name: 'a' }, { name: 'b', description: '2' }] });

    expect(JSON.stringify(sorted)).toBe(JSON.stringify({ tags: [{ name: 'a' }, { name: 'b', description: '1' }, { name: 'b', description: '2' }] }));
  });

  it('[api:openapi-sorted] values that are not an OpenAPI document come back untouched', () => {
    expect(sortOpenApi(null)).toBeNull();
    expect(sortOpenApi({ paths: 1, components: 2, tags: 3, webhooks: 4 })).toEqual({ paths: 1, components: 2, tags: 3, webhooks: 4 });
    expect(sortOpenApi({ paths: { '/a': 1 }, components: { schemas: 5 }, tags: [{ title: 'x' }, { name: 'a' }] })).toEqual({
      paths: { '/a': 1 },
      components: { schemas: 5 },
      tags: [{ title: 'x' }, { name: 'a' }],
    });
  });
});
