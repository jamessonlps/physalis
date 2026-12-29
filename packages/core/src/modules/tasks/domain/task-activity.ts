import {
  ActivityDetail,
  ActivityValue,
  FieldType,
  ListTaskActivityInput,
  ADD_LINK_OPERATION,
  LINK_PULL_REQUEST_OPERATION,
  REMOVE_LINK_OPERATION,
  UNLINK_PULL_REQUEST_OPERATION,
  Recurrence,
  SET_FIELD_VALUE_OPERATION,
  LinkOtherKind,
  TaskLinkRelation,
  TASK_CHANGE_FIELDS,
  type TaskId,
  type ActivityChange,
} from '@physalis/contracts';
import { z } from 'zod';
import {
  ADD_CHECKLIST_ITEM_OPERATION,
  CREATE_CHECKLIST_OPERATION,
  DELETE_CHECKLIST_ITEM_OPERATION,
  DELETE_CHECKLIST_OPERATION,
  RENAME_CHECKLIST_OPERATION,
  REORDER_CHECKLIST_ITEMS_OPERATION,
  UPDATE_CHECKLIST_ITEM_OPERATION,
} from '../../task-content/domain/checklists.ts';
import { BULK_UPDATE_TASKS_OPERATION, UNDO_BULK_UPDATE_TASKS_OPERATION } from './bulk-update.ts';
import { canonicalTaskLocator, decodeCursor, type TaskLocatorText } from '../../../shared/domain/index.ts';
import { ActivityCursorKey } from './cursor.ts';
import { parseOrFail } from '../../../shared/domain/index.ts';
import { ADD_ATTACHMENT_OPERATION, REMOVE_ATTACHMENT_OPERATION } from '../../files/domain/files.ts';
import { SET_RECURRENCE_OPERATION, SPAWN_OCCURRENCE_OPERATION } from './recurrence.ts';
import { requestHash } from '../../../shared/domain/index.ts';
import { DELETE_STATUS_OPERATION, REPLACE_STATUSES_OPERATION } from '../../hierarchy/domain/statuses.ts';
import { ADD_TAG_OPERATION, REMOVE_TAG_OPERATION } from '../../task-content/domain/tags.ts';
import { UNDO_SESSION_OPERATION } from '../../../shared/domain/index.ts';
import { UPDATE_TASK_OPERATION } from './update-task.ts';

export const LIST_TASK_ACTIVITY_OPERATION = 'list_task_activity';

export function normalizeSubtasksInput(value: unknown): TaskLocatorText {
  return canonicalTaskLocator(value);
}

export interface NormalizedTaskActivity {
  readonly taskId: TaskLocatorText;
  readonly limit: number;
  readonly cursor: string | null;
}

export interface TaskActivityPage {
  readonly after: ActivityCursorKey | null;
  readonly queryHash: string;
}

export function normalizeTaskActivityInput(taskId: unknown, value: unknown): NormalizedTaskActivity {
  const task = canonicalTaskLocator(taskId);
  const parsed = parseOrFail(ListTaskActivityInput, value);
  return { taskId: task, limit: parsed.limit, cursor: parsed.cursor ?? null };
}

export function taskActivityPage(taskId: TaskId, cursor: string | null): TaskActivityPage {
  const queryHash = requestHash(LIST_TASK_ACTIVITY_OPERATION, { taskId });
  return { after: cursor === null ? null : decodeCursor(cursor, queryHash, ActivityCursorKey), queryHash };
}

const FieldValues = z.looseObject(Object.fromEntries(TASK_CHANGE_FIELDS.map((field) => [field, ActivityValue.optional()])));
const UpdatePayload = z.object({ before: FieldValues, after: FieldValues });

const CORE_CHANGE_OPERATIONS: ReadonlySet<string> = new Set([
  UPDATE_TASK_OPERATION,
  UNDO_SESSION_OPERATION,
  BULK_UPDATE_TASKS_OPERATION,
  UNDO_BULK_UPDATE_TASKS_OPERATION,
  DELETE_STATUS_OPERATION,
  REPLACE_STATUSES_OPERATION,
]);

export function activityChanges(operation: string, before: unknown, after: unknown): ActivityChange[] {
  if (!CORE_CHANGE_OPERATIONS.has(operation)) return [];
  const payload = UpdatePayload.parse({ before, after });
  const changes: ActivityChange[] = [];
  for (const field of TASK_CHANGE_FIELDS) {
    const to = payload.after[field];
    if (to !== undefined) changes.push({ field, from: payload.before[field] ?? null, to });
  }
  return changes;
}

const TagPayload = z.object({ tagId: z.uuid(), name: z.string() });

const ChecklistPayload = z.object({ checklistId: z.uuid(), title: z.string(), text: z.string().optional(), done: z.boolean().optional() });

const ItemUpdatePayload = ChecklistPayload.extend({ text: z.string(), done: z.boolean() });

const FieldPayload = z.object({ fieldId: z.uuid(), name: z.string(), type: FieldType, value: ActivityValue });

const LinkPayload = z.object({ linkId: z.uuid(), relation: TaskLinkRelation, otherKind: LinkOtherKind.default('task'), ref: z.string() });

const AttachmentPayload = z.object({ attachmentId: z.uuid(), fileId: z.uuid(), name: z.string() });

const PullRequestPayload = z.object({ pullRequestId: z.uuid(), owner: z.string(), repo: z.string(), number: z.int() });

const OccurrencePayload = z.object({ taskId: z.uuid(), ref: z.string(), dueDate: z.string() });

function checklistDetail(
  payload: z.infer<typeof ChecklistPayload>,
  extra: { previousTitle?: string; previousText?: string; done?: boolean } = {},
): ActivityDetail {
  return ActivityDetail.parse({
    kind: 'checklist',
    checklistId: payload.checklistId,
    title: payload.title,
    text: payload.text ?? null,
    previousTitle: extra.previousTitle ?? null,
    previousText: extra.previousText ?? null,
    done: extra.done ?? null,
  });
}

export function activityDetail(operation: string, before: unknown, after: unknown): ActivityDetail | null {
  switch (operation) {
    case ADD_TAG_OPERATION:
      return ActivityDetail.parse({ kind: 'tag', ...TagPayload.parse(after) });
    case REMOVE_TAG_OPERATION:
      return ActivityDetail.parse({ kind: 'tag', ...TagPayload.parse(before) });
    case CREATE_CHECKLIST_OPERATION:
    case ADD_CHECKLIST_ITEM_OPERATION:
      return checklistDetail(ChecklistPayload.parse(after));
    case DELETE_CHECKLIST_OPERATION:
    case DELETE_CHECKLIST_ITEM_OPERATION:
    case REORDER_CHECKLIST_ITEMS_OPERATION:
      return checklistDetail(ChecklistPayload.parse(before));
    case RENAME_CHECKLIST_OPERATION:
      return checklistDetail(ChecklistPayload.parse(after), { previousTitle: ChecklistPayload.parse(before).title });
    case UPDATE_CHECKLIST_ITEM_OPERATION: {
      const was = ItemUpdatePayload.parse(before);
      const now = ItemUpdatePayload.parse(after);
      return checklistDetail(now, {
        ...(was.text === now.text ? {} : { previousText: was.text }),
        ...(was.done === now.done ? {} : { done: now.done }),
      });
    }
    case SET_FIELD_VALUE_OPERATION: {
      const was = FieldPayload.parse(before);
      const now = FieldPayload.parse(after);
      return ActivityDetail.parse({ kind: 'field', fieldId: now.fieldId, name: now.name, type: now.type, from: was.value, to: now.value });
    }
    case ADD_LINK_OPERATION:
      return ActivityDetail.parse({ kind: 'link', ...LinkPayload.parse(after) });
    case REMOVE_LINK_OPERATION:
      return ActivityDetail.parse({ kind: 'link', ...LinkPayload.parse(before) });
    case ADD_ATTACHMENT_OPERATION: {
      const attachment = AttachmentPayload.parse(after);
      return ActivityDetail.parse({ kind: 'attachment', attachmentId: attachment.attachmentId, name: attachment.name });
    }
    case REMOVE_ATTACHMENT_OPERATION: {
      const attachment = AttachmentPayload.parse(before);
      return ActivityDetail.parse({ kind: 'attachment', attachmentId: attachment.attachmentId, name: attachment.name });
    }
    case LINK_PULL_REQUEST_OPERATION:
      return ActivityDetail.parse({ kind: 'pull_request', ...PullRequestPayload.parse(after) });
    case UNLINK_PULL_REQUEST_OPERATION:
      return ActivityDetail.parse({ kind: 'pull_request', ...PullRequestPayload.parse(before) });
    case SET_RECURRENCE_OPERATION:
      return ActivityDetail.parse({ kind: 'recurrence', recurrence: Recurrence.nullable().parse(after) });
    case SPAWN_OCCURRENCE_OPERATION: {
      const occurrence = OccurrencePayload.parse(after);
      return ActivityDetail.parse({ kind: 'occurrence', ref: occurrence.ref, dueDate: occurrence.dueDate });
    }
    default:
      return null;
  }
}
