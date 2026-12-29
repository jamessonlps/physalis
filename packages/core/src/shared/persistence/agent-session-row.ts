import { WorkPeriodOutput, type SessionWriteTotal } from '@physalis/contracts';
import { agentSessions } from '@physalis/db';
import { z } from 'zod';
import { periodLastWriteAt, workPeriodState } from '../domain/work-period.ts';

export function isoOrNull(date: Date | null): string | null {
  return date === null ? null : date.toISOString();
}

export const SESSION_COLUMNS = {
  id: agentSessions.id,
  workspaceId: agentSessions.workspaceId,
  agentActorId: agentSessions.agentActorId,
  authorizedByUserId: agentSessions.authorizedByUserId,
  name: agentSessions.name,
  startedAt: agentSessions.startedAt,
  expiresAt: agentSessions.expiresAt,
  endedAt: agentSessions.endedAt,
};

export const SessionColumnsRow = z.object({
  id: z.string(),
  workspaceId: z.string(),
  agentActorId: z.string(),
  authorizedByUserId: z.string(),
  name: z.string(),
  startedAt: z.date(),
  expiresAt: z.date(),
  endedAt: z.date().nullable(),
});

export type SessionRow = z.infer<typeof SessionColumnsRow>;

export interface WorkPeriodExtras {
  readonly agentName: string;
  readonly connectionId: string | null;
  readonly totals: readonly SessionWriteTotal[];
}

export function toWorkPeriodOutput(value: unknown, extras: WorkPeriodExtras, now: Date): WorkPeriodOutput {
  const row = SessionColumnsRow.parse(value);
  const state = workPeriodState(row, now);
  return WorkPeriodOutput.parse({
    id: row.id,
    connectionId: extras.connectionId,
    name: row.name,
    agent: { id: row.agentActorId, name: extras.agentName },
    authorizedByUserId: row.authorizedByUserId,
    state,
    startedAt: row.startedAt.toISOString(),
    lastWriteAt: periodLastWriteAt(row).toISOString(),
    endedAt: isoOrNull(row.endedAt ?? (state === 'closed' ? row.expiresAt : null)),
    totals: extras.totals,
  });
}
