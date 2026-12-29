import type { ChatMessageData } from '@physalis/ui';

const dateFormat = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', year: 'numeric' });

export function chatFileSlug(title: string): string {
  const slug = title
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return slug === '' ? 'conversation' : slug;
}

export interface MockChatExport {
  fileName: string;
  markdown: string;
}

export function mockChatExport(title: string, startedAt: string, messages: readonly ChatMessageData[]): MockChatExport {
  const day = new Date(startedAt);
  const iso = day.toISOString().slice(0, 10);
  const lines = [`# ${title}`, '', `Started on ${dateFormat.format(day)}`];
  for (const message of messages) {
    if (message.role === 'user') {
      lines.push('', '## Question', '', message.markdown);
      continue;
    }
    lines.push('', `### Answer${message.model === undefined ? '' : ` — ${message.model}`}`, '', message.markdown);
    for (const edit of message.edits ?? []) {
      lines.push('', `**Edit:** ${edit.ref} — ${edit.title}${edit.state === 'undone' ? ' (undone)' : ''}`);
      for (const change of edit.changes) lines.push(`- ${change.label}: ${change.before} → ${change.after}`);
    }
  }
  return { fileName: `${chatFileSlug(title)}-${iso}.md`, markdown: `${lines.join('\n')}\n` };
}
