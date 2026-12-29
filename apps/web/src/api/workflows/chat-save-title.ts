import type { ChatMessageData } from '@physalis/ui';

export function questionBefore(messages: readonly ChatMessageData[], answerId: string): string {
  const index = messages.findIndex((candidate) => candidate.id === answerId);
  if (index < 0) return '';
  return messages.slice(0, index).findLast((candidate) => candidate.role === 'user')?.markdown ?? '';
}
