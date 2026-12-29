import { notFound, type TaskOutput } from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import type { ToolContext } from './define.ts';

export async function readVisibleTask(tool: ToolContext, ref: string): Promise<TaskOutput> {
  const task = await tool.core.getTask(tool.ctx, ref);
  if (task.archivedAt !== null) throw new DomainFailure(notFound('task'));
  return task;
}

type ResolvedTask = Awaited<ReturnType<Core['resolveTaskRefs']>>[number];

export async function resolveTasks(tool: ToolContext, refs: readonly string[]): Promise<readonly ResolvedTask[]> {
  return tool.core.resolveTaskRefs(tool.ctx, refs);
}

export function taskAt(tasks: readonly ResolvedTask[], index: number): ResolvedTask {
  const task = tasks[index];
  if (task === undefined) throw new DomainFailure(notFound('task'));
  return task;
}
