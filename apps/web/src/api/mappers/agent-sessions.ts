import type { ListWorkPeriodsOutput, WorkPeriodOutput } from '@physalis/contracts';
import type { InfiniteData } from '@tanstack/react-query';
import type { Actor, AgentSession } from '@physalis/ui';

import { unknownActor } from './actors';

export interface SessionContext {
  self: { userId: string; actor: Actor } | null;
}

export function toAgentSession(output: WorkPeriodOutput, context: SessionContext): AgentSession {
  const authorizedBy: Actor = context.self?.userId === output.authorizedByUserId ? context.self.actor : unknownActor(output.authorizedByUserId);
  return {
    id: output.id,
    connectionId: output.connectionId,
    name: output.name,
    agent: { id: output.agent.id, name: output.agent.name, kind: 'agent' },
    authorizedBy,
    state: output.state,
    startedAt: output.startedAt,
    lastWriteAt: output.lastWriteAt,
    endedAt: output.endedAt,
    totals: output.totals.map(({ operation, count }) => ({ operation, count })),
  };
}

export function nextPeriodsPageOf(page: ListWorkPeriodsOutput): string | null {
  return page.nextCursor;
}

export function toAgentSessions(pages: readonly ListWorkPeriodsOutput[], context: SessionContext): AgentSession[] {
  const seen = new Set<string>();
  const periods: AgentSession[] = [];
  for (const item of pages.flatMap((page) => page.items)) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    periods.push(toAgentSession(item, context));
  }
  return periods;
}

export function firstPageOnly(data: unknown): unknown {
  if (typeof data !== 'object' || data === null || !('pages' in data) || !('pageParams' in data)) return data;
  const { pages, pageParams } = data;
  if (!Array.isArray(pages) || !Array.isArray(pageParams)) return data;
  const trimmed: InfiniteData<unknown> = { pages: pages.slice(0, 1), pageParams: pageParams.slice(0, 1) };
  return trimmed;
}

export function hasOpenSession(sessions: readonly { state: string }[] | undefined): boolean {
  return sessions?.some((session) => session.state === 'open') ?? false;
}
