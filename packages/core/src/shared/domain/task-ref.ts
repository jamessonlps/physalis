import { TASK_REF_PATTERN, TASK_REF_PREFIX, TaskId, TaskRef, validation } from '@physalis/contracts';
import { DomainFailure } from './errors.ts';

export function formatTaskRef(number: number): TaskRef {
  return TaskRef.parse(`${TASK_REF_PREFIX}-${String(number)}`);
}

export function taskRefFrom(text: string): TaskRef | null {
  const candidate = text.trim().toUpperCase();
  return TASK_REF_PATTERN.test(candidate) ? TaskRef.parse(candidate) : null;
}

export type TaskLocator = { readonly by: 'id'; readonly id: TaskId } | { readonly by: 'ref'; readonly ref: TaskRef };

export function parseTaskLocator(value: string): TaskLocator {
  const id = TaskId.safeParse(value);
  if (id.success) return { by: 'id', id: id.data };
  const ref = taskRefFrom(value);
  if (ref !== null) return { by: 'ref', ref };
  throw new DomainFailure(validation([{ path: ['task'], code: 'invalid_locator' }]));
}

export type TaskLocatorText = TaskId | TaskRef;

export function canonicalTaskLocator(value: unknown): TaskLocatorText {
  const locator = parseTaskLocator(typeof value === 'string' ? value : '');
  return locator.by === 'id' ? locator.id : locator.ref;
}
