import { METRIC_ATTRIBUTES, METRIC_NAMES, meter } from '@physalis/telemetry';
import type { ChatToolName } from './chat-tools.ts';

export function recordChatToolCall(tool: ChatToolName, failed: boolean): void {
  meter().add(METRIC_NAMES.chatToolCalls, 1, { [METRIC_ATTRIBUTES.tool]: tool, [METRIC_ATTRIBUTES.outcome]: failed ? 'error' : 'ok' });
}
