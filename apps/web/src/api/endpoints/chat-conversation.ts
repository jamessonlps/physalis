import { ChatUsageOutput } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';

const DEFAULT_BASE_URL = '/api';

const conversationPath = (workspaceId: string, conversationId: string, ...segments: string[]) => workspacePath(workspaceId, 'chat', 'conversations', conversationId, ...segments);

export function chatExportPath(workspaceId: string, conversationId: string, baseUrl: string = DEFAULT_BASE_URL): string {
  return `${baseUrl}${conversationPath(workspaceId, conversationId, 'export')}?format=md`;
}

export function fetchChatUsage(client: ApiClient, workspaceId: string, conversationId: string, signal?: AbortSignal): Promise<ChatUsageOutput> {
  return client.read({ path: conversationPath(workspaceId, conversationId, 'usage'), schema: ChatUsageOutput, ...withSignal(signal) });
}
