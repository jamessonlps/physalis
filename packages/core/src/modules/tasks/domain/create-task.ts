import {
  AgentCreateTaskInput,
  DESCRIPTION_MAX_LENGTH,
  TITLE_MAX_LENGTH,
  validation,
  type ActorId,
  type ListId,
  type StatusId,
  type TaskPriority,
  type TaskType,
  type ValidationIssue,
} from '@physalis/contracts';
import { canonicalTaskLocator, DomainFailure, parseOrFail, type TaskLocatorText } from '../../../shared/domain/index.ts';
import { normalizeItemSource, normalizeItemTagNames, type NormalizedItemSource } from '../../../shared/domain/index.ts';
import { normalizeText } from '../../../shared/domain/index.ts';

export const CREATE_TASK_OPERATION = 'create_task';

export type NormalizedCreateTask = {
  readonly listId: ListId;
  readonly title: string;
  readonly descriptionMd: string;
  readonly statusId: StatusId | null;
  readonly parentTaskId: TaskLocatorText | null;
  readonly taskType: TaskType;
  readonly priority: TaskPriority | null;
  readonly startDate: string | null;
  readonly dueDate: string | null;
  readonly assigneeActorId: ActorId | null;
  readonly estimateMinutes: number | null;
  readonly source: NormalizedItemSource | null;
  readonly tags: readonly string[];
};

export function normalizeCreateTaskInput(value: unknown): NormalizedCreateTask {
  const parsed = parseOrFail(AgentCreateTaskInput, value);
  const issues: ValidationIssue[] = [];
  const title = normalizeText(parsed.title, ['title'], TITLE_MAX_LENGTH, issues);
  const descriptionMd = normalizeText(parsed.descriptionMd ?? '', ['descriptionMd'], DESCRIPTION_MAX_LENGTH, issues);
  const startDate = parsed.startDate ?? null;
  const dueDate = parsed.dueDate ?? null;
  if (startDate !== null && dueDate !== null && startDate > dueDate) {
    issues.push({ path: ['startDate'], code: 'start_after_due' });
  }
  const source = normalizeItemSource(parsed.source, issues);
  const tags = normalizeItemTagNames(parsed.tags, issues);
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return {
    listId: parsed.listId,
    title,
    descriptionMd,
    statusId: parsed.statusId ?? null,
    parentTaskId: parsed.parentTaskId === undefined || parsed.parentTaskId === null ? null : canonicalTaskLocator(parsed.parentTaskId),
    taskType: parsed.taskType ?? 'task',
    priority: parsed.priority ?? null,
    startDate,
    dueDate,
    assigneeActorId: parsed.assigneeActorId ?? null,
    estimateMinutes: parsed.estimateMinutes ?? null,
    source,
    tags,
  };
}
