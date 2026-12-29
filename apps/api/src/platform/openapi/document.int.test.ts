import { Validator } from '@seriousme/openapi-schema-validator';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createOpenApiDocument } from './document.ts';

const STORED = new URL('../../../openapi.json', import.meta.url);

const DOCUMENTED_STATUSES: Record<string, number[]> = {
  'GET /health': [200, 500],
  'GET /health/live': [200, 500],
  'GET /health/ready': [200, 500, 503],
  'POST /auth/login': [200, 401, 403, 413, 415, 422, 429, 500],
  'POST /auth/logout': [204, 401, 403, 413, 500],
  'GET /me': [200, 401, 500],
  'PATCH /me': [200, 401, 403, 413, 415, 422, 429, 500],
  'POST /auth/password': [200, 401, 403, 413, 415, 422, 429, 500],
  'GET /auth/first-access': [200, 500],
  'POST /auth/first-access': [201, 403, 404, 413, 415, 422, 429, 500],
  'GET /auth/providers': [200, 500],
  'GET /auth/google/start': [302, 404, 500],
  'GET /auth/google/callback': [302, 404, 500],
  'GET /events': [200, 401, 403, 429, 500, 503],
  'POST /workspaces/{workspaceId}/tasks': [200, 201, 401, 403, 404, 409, 413, 415, 422, 500],
  'GET /workspaces/{workspaceId}/tasks/{task}': [200, 401, 403, 404, 422, 500],
  'GET /workspaces/{workspaceId}/search/tasks': [200, 401, 403, 404, 422, 500],
  'GET /workspaces/{workspaceId}/search': [200, 401, 403, 404, 422, 500],
  'PATCH /workspaces/{workspaceId}/tasks/{task}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/tasks/{task}/reorder': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/tasks/move': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/tasks/move/undo': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/tasks/bulk': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/tasks/bulk/undo': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/tasks/{task}/parent': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'GET /workspaces/{workspaceId}/actors': [200, 401, 403, 404, 422, 500],
  'GET /workspaces/{workspaceId}/hierarchy': [200, 401, 403, 404, 422, 500],
  'GET /workspaces/{workspaceId}/lists/{listId}/tasks': [200, 401, 403, 404, 422, 500],
  'GET /workspaces/{workspaceId}/tasks/{task}/subtasks': [200, 401, 403, 404, 422, 500],
  'GET /workspaces/{workspaceId}/tasks/{task}/activity': [200, 401, 403, 404, 422, 500],
  'GET /workspaces/{workspaceId}/my-work': [200, 401, 403, 404, 422, 500],
  'POST /workspaces/{workspaceId}/spaces': [200, 201, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/docs': [200, 201, 401, 403, 404, 409, 413, 415, 422, 500],
  'GET /workspaces/{workspaceId}/docs': [200, 401, 403, 404, 422, 500],
  'GET /workspaces/{workspaceId}/docs/{doc}': [200, 401, 403, 404, 422, 500],
  'PATCH /workspaces/{workspaceId}/docs/{doc}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/folders': [200, 201, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/lists': [200, 201, 401, 403, 404, 409, 413, 415, 422, 500],
  'PATCH /workspaces/{workspaceId}/spaces/{spaceId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'PATCH /workspaces/{workspaceId}/folders/{folderId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/spaces/{spaceId}/reorder': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/folders/{folderId}/move': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/lists/{listId}/move': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/docs/{doc}/move': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'PATCH /workspaces/{workspaceId}/lists/{listId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'GET /workspaces/{workspaceId}/connections': [200, 401, 403, 404, 422, 500],
  'POST /workspaces/{workspaceId}/connections': [200, 201, 401, 403, 404, 409, 413, 415, 422, 500],
  'GET /workspaces/{workspaceId}/connections/{connectionId}': [200, 401, 403, 404, 422, 500],
  'PATCH /workspaces/{workspaceId}/connections/{connectionId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'DELETE /workspaces/{workspaceId}/connections/{connectionId}': [200, 401, 403, 404, 409, 413, 422, 500],
  'GET /workspaces/{workspaceId}/oauth/requests/{requestId}': [200, 401, 403, 404, 422, 500],
  'POST /workspaces/{workspaceId}/oauth/requests/{requestId}/approve': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/oauth/requests/{requestId}/deny': [200, 401, 403, 404, 409, 413, 422, 500],
  'GET /workspaces/{workspaceId}/agent-sessions': [200, 401, 403, 404, 422, 500],
  'GET /workspaces/{workspaceId}/agent-sessions/{sessionId}': [200, 401, 403, 404, 422, 500],
  'GET /workspaces/{workspaceId}/agent-sessions/{sessionId}/writes': [200, 401, 403, 404, 422, 500],
  'GET /workspaces/{workspaceId}/backup': [200, 401, 403, 404, 422, 500],
  'PUT /workspaces/{workspaceId}/backup/destination': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/backup/destination/validation': [200, 401, 403, 404, 422, 500],
  'GET /workspaces/{workspaceId}/backup/folders': [200, 401, 403, 404, 409, 422, 500, 503],
  'GET /workspaces/{workspaceId}/agent-sessions/{sessionId}/undo': [200, 401, 403, 404, 422, 500],
  'POST /workspaces/{workspaceId}/agent-sessions/{sessionId}/undo': [200, 401, 403, 404, 409, 413, 422, 500],
  'GET /workspaces/{workspaceId}/fields': [200, 401, 403, 404, 422, 500],
  'POST /workspaces/{workspaceId}/fields': [200, 201, 401, 403, 404, 409, 413, 415, 422, 500],
  'PATCH /workspaces/{workspaceId}/fields/{fieldId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'DELETE /workspaces/{workspaceId}/fields/{fieldId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'GET /workspaces/{workspaceId}/lists/{listId}/views': [200, 401, 403, 404, 422, 500],
  'POST /workspaces/{workspaceId}/lists/{listId}/views': [200, 201, 401, 403, 404, 409, 413, 415, 422, 500],
  'PATCH /workspaces/{workspaceId}/lists/{listId}/views/{viewId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'DELETE /workspaces/{workspaceId}/lists/{listId}/views/{viewId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'PUT /workspaces/{workspaceId}/lists/{listId}/origin-views': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'GET /workspaces/{workspaceId}/lists/{listId}/statuses': [200, 401, 403, 404, 422, 500],
  'POST /workspaces/{workspaceId}/lists/{listId}/statuses': [200, 201, 401, 403, 404, 409, 413, 415, 422, 500],
  'PUT /workspaces/{workspaceId}/lists/{listId}/statuses': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'PATCH /workspaces/{workspaceId}/lists/{listId}/statuses/{statusId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/lists/{listId}/statuses/{statusId}/reorder': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'DELETE /workspaces/{workspaceId}/lists/{listId}/statuses/{statusId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'GET /workspaces/{workspaceId}/tags': [200, 401, 403, 404, 422, 500],
  'POST /workspaces/{workspaceId}/tags': [200, 201, 401, 403, 404, 409, 413, 415, 422, 500],
  'PATCH /workspaces/{workspaceId}/tags/{tagId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'DELETE /workspaces/{workspaceId}/tags/{tagId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'GET /workspaces/{workspaceId}/tasks/{task}/tags': [200, 401, 403, 404, 422, 500],
  'PUT /workspaces/{workspaceId}/tasks/{task}/tags': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/tasks/archive': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/tasks/restore': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'GET /workspaces/{workspaceId}/archived-tasks': [200, 401, 403, 404, 422, 500],
  'DELETE /workspaces/{workspaceId}/tasks/{task}': [200, 401, 403, 404, 409, 413, 422, 500],
  'POST /workspaces/{workspaceId}/tasks/{task}/restore-from-trash': [200, 401, 403, 404, 409, 413, 422, 500],
  'GET /workspaces/{workspaceId}/trash': [200, 401, 403, 404, 422, 500],
  'DELETE /workspaces/{workspaceId}/trash/{task}': [200, 401, 403, 404, 409, 413, 422, 500],
  'POST /workspaces/{workspaceId}/docs/{doc}/restore': [200, 401, 403, 404, 409, 413, 422, 500],
  'POST /workspaces/{workspaceId}/docs/{doc}/archive': [200, 401, 403, 404, 409, 413, 422, 500],
  'DELETE /workspaces/{workspaceId}/docs/{doc}': [200, 401, 403, 404, 409, 413, 422, 500],
  'POST /workspaces/{workspaceId}/docs/{doc}/restore-from-trash': [200, 401, 403, 404, 409, 413, 422, 500],
  'DELETE /workspaces/{workspaceId}/trash/docs/{doc}': [200, 401, 403, 404, 409, 413, 422, 500],
  'GET /workspaces/{workspaceId}/docs/{doc}/versions': [200, 401, 403, 404, 422, 500],
  'GET /workspaces/{workspaceId}/docs/{doc}/versions/{versionId}': [200, 401, 403, 404, 422, 500],
  'POST /workspaces/{workspaceId}/docs/{doc}/versions/{versionId}/restore': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'GET /workspaces/{workspaceId}/docs/{doc}/restores/{operationId}': [200, 401, 403, 404, 422, 500],
  'GET /workspaces/{workspaceId}/archived-docs': [200, 401, 403, 404, 422, 500],
  'GET /workspaces/{workspaceId}/plans': [200, 401, 403, 404, 422, 500],
  'GET /workspaces/{workspaceId}/plans/{planId}': [200, 401, 403, 404, 422, 500],
  'POST /workspaces/{workspaceId}/plans/{planId}/approve': [200, 401, 403, 404, 409, 413, 422, 500],
  'POST /workspaces/{workspaceId}/plans/{planId}/reject': [200, 401, 403, 404, 409, 413, 422, 500],
  'GET /workspaces/{workspaceId}/imports/latest': [200, 401, 403, 404, 422, 500],
  'POST /workspaces/{workspaceId}/imports/{importId}/retry-failed': [200, 401, 403, 404, 409, 413, 422, 500],
  'POST /workspaces/{workspaceId}/import-notes/{noteId}/retry': [200, 401, 403, 404, 409, 413, 422, 500],
  'GET /workspaces/{workspaceId}/tasks/{task}/fields': [200, 401, 403, 404, 422, 500],
  'PATCH /workspaces/{workspaceId}/tasks/{task}/fields': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'GET /workspaces/{workspaceId}/tasks/{task}/links': [200, 401, 403, 404, 422, 500],
  'POST /workspaces/{workspaceId}/tasks/{task}/links': [200, 201, 401, 403, 404, 409, 413, 415, 422, 500],
  'DELETE /workspaces/{workspaceId}/tasks/{task}/links/{linkId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'GET /workspaces/{workspaceId}/tasks/{task}/link-candidates': [200, 401, 403, 404, 422, 500],
  'GET /workspaces/{workspaceId}/tasks/{task}/docs': [200, 401, 403, 404, 422, 500],
  'POST /workspaces/{workspaceId}/tasks/{task}/docs': [200, 201, 401, 403, 404, 409, 413, 415, 422, 500],
  'DELETE /workspaces/{workspaceId}/tasks/{task}/docs/{linkId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'GET /workspaces/{workspaceId}/github': [200, 401, 403, 404, 422, 500],
  'PUT /workspaces/{workspaceId}/github/credential': [200, 401, 403, 404, 409, 413, 415, 422, 500, 503],
  'DELETE /workspaces/{workspaceId}/github/credential': [200, 401, 403, 404, 409, 413, 422, 500],
  'GET /workspaces/{workspaceId}/tasks/{task}/pull-requests': [200, 401, 403, 404, 422, 500],
  'POST /workspaces/{workspaceId}/tasks/{task}/pull-requests': [200, 201, 401, 403, 404, 409, 413, 415, 422, 500],
  'DELETE /workspaces/{workspaceId}/tasks/{task}/pull-requests/{pullRequestId}': [200, 401, 403, 404, 409, 413, 422, 500],
  'GET /workspaces/{workspaceId}/docs/{doc}/references': [200, 401, 403, 404, 422, 500],
  'GET /workspaces/{workspaceId}/mention-candidates': [200, 401, 403, 404, 422, 500],
  'GET /workspaces/{workspaceId}/tasks/{task}/recurrence': [200, 401, 403, 404, 422, 500],
  'PUT /workspaces/{workspaceId}/tasks/{task}/recurrence': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'GET /workspaces/{workspaceId}/tasks/{task}/reminders': [200, 401, 403, 404, 422, 500],
  'POST /workspaces/{workspaceId}/tasks/{task}/reminders': [200, 201, 401, 403, 404, 409, 413, 415, 422, 500],
  'DELETE /workspaces/{workspaceId}/reminders/{reminderId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/reminders/{reminderId}/retry': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'GET /workspaces/{workspaceId}/notifications': [200, 401, 403, 404, 422, 500],
  'GET /workspaces/{workspaceId}/notifications/unread-count': [200, 401, 403, 404, 422, 500],
  'POST /workspaces/{workspaceId}/notifications/read-all': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/notifications/{notificationId}/read': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/tasks/{task}/notifications/read': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'GET /workspaces/{workspaceId}/tasks/{task}/comments': [200, 401, 403, 404, 422, 500],
  'POST /workspaces/{workspaceId}/tasks/{task}/comments': [200, 201, 401, 403, 404, 409, 413, 415, 422, 500],
  'PATCH /workspaces/{workspaceId}/tasks/{task}/comments/{commentId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'DELETE /workspaces/{workspaceId}/tasks/{task}/comments/{commentId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/files': [201, 401, 403, 404, 413, 422, 500, 503],
  'GET /workspaces/{workspaceId}/files/{fileId}/content': [200, 401, 403, 404, 422, 500, 503],
  'DELETE /workspaces/{workspaceId}/files/{fileId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'GET /workspaces/{workspaceId}/items/{ownerId}/attachments': [200, 401, 403, 404, 422, 500],
  'POST /workspaces/{workspaceId}/items/{ownerId}/attachments': [200, 201, 401, 403, 404, 409, 413, 415, 422, 500],
  'DELETE /workspaces/{workspaceId}/items/{ownerId}/attachments/{attachmentId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'GET /workspaces/{workspaceId}/favorites': [200, 401, 403, 404, 422, 500],
  'PUT /workspaces/{workspaceId}/favorites/lists/{listId}': [200, 401, 403, 404, 409, 422, 500],
  'DELETE /workspaces/{workspaceId}/favorites/lists/{listId}': [200, 401, 403, 404, 409, 422, 500],
  'PUT /workspaces/{workspaceId}/favorites/tasks/{task}': [200, 401, 403, 404, 409, 422, 500],
  'DELETE /workspaces/{workspaceId}/favorites/tasks/{task}': [200, 401, 403, 404, 409, 422, 500],
  'GET /workspaces/{workspaceId}/ai/providers': [200, 401, 403, 404, 422, 500],
  'GET /workspaces/{workspaceId}/ai/policies': [200, 401, 403, 404, 422, 500],
  'PUT /workspaces/{workspaceId}/ai/providers/{provider}/credential': [200, 401, 403, 404, 409, 413, 415, 422, 500, 503],
  'DELETE /workspaces/{workspaceId}/ai/providers/{provider}/credential': [200, 401, 403, 404, 409, 413, 422, 500],
  'PUT /workspaces/{workspaceId}/ai/app-models': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'PUT /workspaces/{workspaceId}/ai/brain-abilities': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'PUT /workspaces/{workspaceId}/spaces/{spaceId}/ai-policy': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/tasks/{task}/ai/description': [200, 401, 403, 404, 409, 413, 415, 422, 499, 500, 502],
  'POST /workspaces/{workspaceId}/tasks/{task}/ai/subtasks': [200, 401, 403, 404, 409, 413, 415, 422, 499, 500, 502],
  'POST /workspaces/{workspaceId}/lists/{listId}/ai/filter': [200, 401, 403, 404, 409, 413, 415, 422, 499, 500, 502],
  'GET /workspaces/{workspaceId}/tasks/{task}/checklists': [200, 401, 403, 404, 422, 500],
  'POST /workspaces/{workspaceId}/tasks/{task}/checklists': [200, 201, 401, 403, 404, 409, 413, 415, 422, 500],
  'PATCH /workspaces/{workspaceId}/checklists/{checklistId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'DELETE /workspaces/{workspaceId}/checklists/{checklistId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/checklists/{checklistId}/items': [200, 201, 401, 403, 404, 409, 413, 415, 422, 500],
  'PUT /workspaces/{workspaceId}/checklists/{checklistId}/items/order': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'PATCH /workspaces/{workspaceId}/checklists/{checklistId}/items/{itemId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'DELETE /workspaces/{workspaceId}/checklists/{checklistId}/items/{itemId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'GET /workspaces/{workspaceId}/chat/conversations': [200, 401, 403, 404, 422, 500],
  'POST /workspaces/{workspaceId}/chat/conversations': [201, 401, 403, 404, 409, 413, 415, 422, 500],
  'GET /workspaces/{workspaceId}/chat/conversations/{conversationId}': [200, 401, 403, 404, 422, 500],
  'PATCH /workspaces/{workspaceId}/chat/conversations/{conversationId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'DELETE /workspaces/{workspaceId}/chat/conversations/{conversationId}': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages': [200, 401, 403, 404, 409, 413, 415, 422, 499, 500],
  'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/retry': [200, 401, 403, 404, 409, 413, 415, 422, 499, 500],
  'POST /workspaces/{workspaceId}/chat/messages': [200, 401, 403, 404, 409, 413, 415, 422, 499, 500],
  'PUT /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/rating': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'DELETE /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/rating': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/proposals/{proposalId}/accept': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/proposals/{proposalId}/discard': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'GET /workspaces/{workspaceId}/chat/context-options': [200, 401, 403, 404, 422, 500],
  'GET /workspaces/{workspaceId}/chat/conversations/{conversationId}/export': [200, 401, 403, 404, 422, 500],
  'GET /workspaces/{workspaceId}/chat/conversations/{conversationId}/usage': [200, 401, 403, 404, 422, 500],
  'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/edits/{editId}/undo': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/doc-actions/{actionId}/undo': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/doc-edits/{editId}/undo': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'POST /workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/structure-actions/{actionId}/undo': [200, 401, 403, 404, 409, 413, 415, 422, 500],
  'GET /workspaces/{workspaceId}/golden-review': [200, 401, 403, 404, 422, 500],
  'POST /workspaces/{workspaceId}/golden-review/{candidateId}/decision': [200, 401, 403, 404, 409, 413, 415, 422, 500],
};

const OperationSchema = z.object({
  responses: z.record(z.string(), z.object({ content: z.record(z.string(), z.object({ schema: z.object({ $ref: z.string().optional() }).optional() })).optional() })),
  security: z.array(z.unknown()).optional(),
});
type Operation = z.infer<typeof OperationSchema>;

function operationsOf(document: ReturnType<typeof createOpenApiDocument>): Map<string, Operation> {
  const operations = new Map<string, Operation>();
  for (const [path, item] of Object.entries(document.paths ?? {})) {
    for (const [method, operation] of Object.entries(item)) {
      operations.set(`${method.toUpperCase()} ${path}`, OperationSchema.parse(operation));
    }
  }
  return operations;
}

describe('[api:openapi-valid] the API\'s OpenAPI document', () => {
  it('[api:openapi-valid] the generated and the stored ones are valid OpenAPI 3.1 by the official schema', async () => {
    for (const source of [z.record(z.string(), z.unknown()).parse(createOpenApiDocument()), fileURLToPath(STORED)]) {
      const validator = new Validator();

      const result = await validator.validate(source);

      expect(result.valid, JSON.stringify(result)).toBe(true);
      expect(validator.version).toBe('3.1');
    }
  });

  it('[api:openapi-valid] each route documents the success and the error responses it can return, and only those', () => {
    const operations = operationsOf(createOpenApiDocument());

    expect([...operations.keys()].sort()).toEqual(Object.keys(DOCUMENTED_STATUSES).sort());
    for (const [name, operation] of operations) {
      expect(Object.keys(operation.responses).map(Number).sort((a, b) => a - b), name).toEqual(DOCUMENTED_STATUSES[name]);
    }
  });

  it('[api:openapi-valid] every error response (4xx and 5xx) uses the single ErrorResponse schema, except the 499 of the AI actions and the chat (the client closed the connection: no body)', () => {
    for (const [name, operation] of operationsOf(createOpenApiDocument())) {
      for (const [status, response] of Object.entries(operation.responses)) {
        if (Number(status) < 400) continue;
        if (status === '499') {
          expect(response.content, `${name} ${status}`).toBeUndefined();
          continue;
        }
        expect(response.content?.['application/json']?.schema?.$ref, `${name} ${status}`).toBe('#/components/schemas/ErrorResponse');
      }
    }
  });

  it('[api:openapi-valid] only /health, /health/live, /health/ready, /auth/login, first access and login with Google stay open; the others require the session cookie or the Bearer', () => {
    const open = [...operationsOf(createOpenApiDocument())].filter(([, operation]) => operation.security === undefined).map(([name]) => name);

    expect(open.sort()).toEqual([
      'GET /auth/first-access',
      'GET /auth/google/callback',
      'GET /auth/google/start',
      'GET /auth/providers',
      'GET /health',
      'GET /health/live',
      'GET /health/ready',
      'POST /auth/first-access',
      'POST /auth/login',
    ]);
    const protectedOperation = operationsOf(createOpenApiDocument()).get('GET /me');
    expect(protectedOperation?.security).toEqual([{ cookieAuth: [] }, { bearerAuth: [] }]);
  });
});
