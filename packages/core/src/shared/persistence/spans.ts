import type { ExecutionContext } from '@physalis/contracts';
import { NO_SESSION, type SpanAttributesInput } from '@physalis/telemetry';

export const FEATURES = { tasks: 'tasks', search: 'search', hierarchy: 'hierarchy', actors: 'actors', myWork: 'my_work', structure: 'structure', agents: 'agents', backup: 'backup', tags: 'tags', reminders: 'reminders', comments: 'comments', docs: 'docs', checklists: 'checklists', fields: 'fields', favorites: 'favorites', recurrence: 'recurrence', ai: 'ai', links: 'links', views: 'views', attachments: 'attachments', brain: 'brain', plans: 'plans', chat: 'chat', imports: 'imports', golden: 'golden', statuses: 'statuses', github: 'github' } as const;

export function spanAttributes(
  ctx: ExecutionContext,
  feature: (typeof FEATURES)[keyof typeof FEATURES],
): SpanAttributesInput {
  return { workspace_id: ctx.workspaceId, session_id: ctx.sessionId ?? NO_SESSION, feature };
}
