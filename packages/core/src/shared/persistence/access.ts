import {
  forbidden,
  notFound,
  UserId,
  type ActorId,
  type ActorKind,
  type ExecutionContext,
  type TaskId,
  type WorkspaceId,
} from '@physalis/contracts';
import { actors } from '@physalis/db';
import { and, eq } from 'drizzle-orm';
import { DomainFailure } from '../domain/errors.ts';
import { locateTaskBy } from './task-locator.ts';
import type { Transaction } from './transaction.ts';

export async function assertActorInWorkspace(tx: Transaction, ctx: ExecutionContext): Promise<ActorKind> {
  const [actor] = await tx
    .select({ kind: actors.kind })
    .from(actors)
    .where(and(eq(actors.workspaceId, ctx.workspaceId), eq(actors.id, ctx.actorId)));
  if (actor === undefined) throw new DomainFailure(forbidden());
  return actor.kind;
}

export async function assertUserActor(tx: Transaction, ctx: ExecutionContext): Promise<UserId> {
  const [actor] = await tx
    .select({ userId: actors.userId })
    .from(actors)
    .where(and(eq(actors.workspaceId, ctx.workspaceId), eq(actors.id, ctx.actorId), eq(actors.kind, 'user')));
  if (actor === undefined) throw new DomainFailure(forbidden());
  return UserId.parse(actor.userId);
}

export async function assertTaskVisible(tx: Transaction, workspaceId: WorkspaceId, locator: string): Promise<TaskId> {
  const task = await locateTaskBy(tx, workspaceId, locator);
  if (task === undefined || task.archived) throw new DomainFailure(notFound('task'));
  return task.id;
}

export async function assertActorExists(tx: Transaction, workspaceId: WorkspaceId, actorId: ActorId): Promise<void> {
  const rows = await tx
    .select({ id: actors.id })
    .from(actors)
    .where(and(eq(actors.workspaceId, workspaceId), eq(actors.id, actorId)));
  if (rows.length === 0) throw new DomainFailure(notFound('actor'));
}
