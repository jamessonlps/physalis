import type { CreateTaskInput, TaskOutput } from '@physalis/contracts';
import { createTask, getTask } from '@physalis/core/testing';
import type { Database } from '@physalis/db';
import { randomUUID } from 'node:crypto';

export type TaskFactoryInput = Partial<CreateTaskInput> &
  Pick<CreateTaskInput, 'listId'> & {
    workspaceId: string;
    actorId: string;
    idempotencyKey?: string;
  };

export async function createTaskViaCore(db: Database, input: TaskFactoryInput): Promise<TaskOutput> {
  const { workspaceId, actorId, idempotencyKey = randomUUID(), title = 'Task test', ...rest } = input;
  const ctx = { workspaceId, actorId };
  const created = await createTask(db, ctx, { ...rest, title }, idempotencyKey);
  return getTask(db, ctx, created.id);
}
