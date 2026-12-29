import type { TaskPriority } from '@physalis/contracts';
import type { PoolTask, Target, Timed } from './api-client.ts';
import { ProveError } from './wait.ts';

export const LOAD_MIX = [
  { kind: 'list', percent: 25, label: 'paginated list (with total and cursor)' },
  { kind: 'hierarchy', percent: 15, label: 'hierarchy' },
  { kind: 'task', percent: 8, label: 'task read' },
  { kind: 'subtasks', percent: 6, label: 'subtasks' },
  { kind: 'activity', percent: 6, label: 'activity' },
  { kind: 'myWork', percent: 10, label: 'My work' },
  { kind: 'search', percent: 10, label: 'search' },
  { kind: 'patch', percent: 15, label: 'task PATCH' },
  { kind: 'create', percent: 5, label: 'task creation' },
] as const;

export type LoadKind = (typeof LOAD_MIX)[number]['kind'];

const STRIDE = 37;
const CYCLE = 100;

export function planLoad(total: number): LoadKind[] {
  const slots = LOAD_MIX.flatMap((entry) => Array.from({ length: entry.percent }, (): LoadKind => entry.kind));
  return Array.from({ length: total }, (_, index): LoadKind => slots[(index * STRIDE) % CYCLE] ?? 'list');
}

export function describeMix(): string {
  return LOAD_MIX.map((entry) => `${String(entry.percent)}% ${entry.label}`).join(', ');
}

export interface LoadClient {
  hierarchy(workspaceId: string): Promise<Timed>;
  listTasks(workspaceId: string, listId: string, cursor?: string): Promise<Timed & { readonly tasks: readonly PoolTask[]; readonly nextCursor: string | null }>;
  readTask(workspaceId: string, taskId: string, path: '' | '/subtasks' | '/activity'): Promise<Timed>;
  myWork(workspaceId: string, today: string): Promise<Timed>;
  searchTasks(workspaceId: string, q: string): Promise<Timed>;
  patchTask(workspaceId: string, task: PoolTask, priority: TaskPriority): Promise<Timed & { readonly revision: number | undefined }>;
  createTask(target: Target, title: string): Promise<Timed>;
}

export type LoadCounts = Readonly<Record<LoadKind, number>>;

const SEARCH_TERMS = ['measurement', 'check'] as const;

export async function runLoad(client: LoadClient, target: Target, total: number, today: string): Promise<LoadCounts> {
  const { workspaceId, listId } = target;
  const first = await client.listTasks(workspaceId, listId);
  const pool = first.tasks.map((task): PoolTask => ({ ...task }));
  if (pool.length === 0) throw new ProveError('the load list has no tasks to read and change');
  const counts: Record<LoadKind, number> = { list: 0, hierarchy: 0, task: 0, subtasks: 0, activity: 0, myWork: 0, search: 0, patch: 0, create: 0 };
  let cursor: string | undefined;

  const check = (kind: LoadKind, index: number, sample: Timed): void => {
    if (sample.status !== 200 && sample.status !== 201) throw new ProveError(`request ${String(index)} (${kind}) returned ${String(sample.status)}`);
  };

  for (const [index, kind] of planLoad(total).entries()) {
    const nth = counts[kind];
    const task = pool[nth % pool.length];
    if (task === undefined) throw new ProveError('the load lost the task list');
    switch (kind) {
      case 'list': {
        const page = await client.listTasks(workspaceId, listId, cursor);
        cursor = page.nextCursor ?? undefined;
        check(kind, index, page);
        break;
      }
      case 'hierarchy':
        check(kind, index, await client.hierarchy(workspaceId));
        break;
      case 'task':
        check(kind, index, await client.readTask(workspaceId, task.id, ''));
        break;
      case 'subtasks':
        check(kind, index, await client.readTask(workspaceId, task.id, '/subtasks'));
        break;
      case 'activity':
        check(kind, index, await client.readTask(workspaceId, task.id, '/activity'));
        break;
      case 'myWork':
        check(kind, index, await client.myWork(workspaceId, today));
        break;
      case 'search':
        check(kind, index, await client.searchTasks(workspaceId, SEARCH_TERMS[nth % SEARCH_TERMS.length] ?? 'measurement'));
        break;
      case 'patch': {
        const patched = await client.patchTask(workspaceId, task, Math.floor(nth / pool.length) % 2 === 0 ? 'high' : 'urgent');
        check(kind, index, patched);
        if (patched.revision === undefined) throw new ProveError(`the PATCH of request ${String(index)} did not return the revision`);
        pool[nth % pool.length] = { id: task.id, revision: patched.revision };
        break;
      }
      case 'create':
        check(kind, index, await client.createTask(target, `Task of the measurement ${String(index)}`));
        break;
    }
    counts[kind] += 1;
  }
  return counts;
}
