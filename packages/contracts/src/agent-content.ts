import './zod-runtime.ts';
import { z } from 'zod';
import { ChecklistItemText, ChecklistTitle } from './checklists.ts';
import { FIELD_VALUE_CHANGES_MAX, FieldValueChange, TaskFieldValues } from './field-values.ts';
import { ChecklistId, ChecklistItemId, TaskId, TaskRef } from './ids.ts';
import { TAG_IDS_MAX, Tag, TagName } from './tags.ts';
import { REVISION_MAX } from './tasks.ts';

export const AGENT_CHECKLIST_OPS_MAX = 50;

const ExpectedRevision = z
  .int()
  .min(1)
  .max(REVISION_MAX)
  .describe(
    'The task revision you read in get_item. A revision different from the current one is conflict revision, with nothing written. It covers the task core and the writes of these tools, not the edits the person makes to tags, fields and checklists.',
  );

const TaskRevision = z.int().min(1);

export const AgentSetTaskTagsInput = z.object({
  expectedRevision: ExpectedRevision,
  add: z.array(TagName).max(TAG_IDS_MAX).optional().describe('Names of the tags to put on the task; the ones that do not exist in the workspace are created (gray).'),
  remove: z.array(TagName).max(TAG_IDS_MAX).optional().describe('Names of the tags to take off the task; one the task does not have is ignored.'),
});
export type AgentSetTaskTagsInput = z.input<typeof AgentSetTaskTagsInput>;

export const AgentSetTaskTagsResponse = z.object({ id: TaskId, ref: TaskRef, revision: TaskRevision, tags: z.array(Tag) });
export type AgentSetTaskTagsResponse = z.infer<typeof AgentSetTaskTagsResponse>;

export const AgentSetTaskFieldsInput = z.object({
  expectedRevision: ExpectedRevision,
  values: z
    .array(FieldValueChange)
    .min(1)
    .max(FIELD_VALUE_CHANGES_MAX)
    .describe('1 to 50 changes { fieldId, value }: text, number, date (YYYY-MM-DD) or the id of the dropdown option; null clears the field. The fields and the options come in get_item.'),
});
export type AgentSetTaskFieldsInput = z.input<typeof AgentSetTaskFieldsInput>;

export const AgentSetTaskFieldsResponse = z.object({ id: TaskId, ref: TaskRef, revision: TaskRevision, fields: TaskFieldValues });
export type AgentSetTaskFieldsResponse = z.infer<typeof AgentSetTaskFieldsResponse>;

export const AGENT_CHECKLIST_OPERATIONS = ['create_checklist', 'add_item', 'rename_item', 'set_item_checked'] as const;
export const AgentChecklistOperation = z.enum(AGENT_CHECKLIST_OPERATIONS);
export type AgentChecklistOperation = z.infer<typeof AgentChecklistOperation>;

const hasOneChecklistLocator = (value: { checklistId?: unknown; checklistName?: unknown }): boolean =>
  (value.checklistId === undefined) !== (value.checklistName === undefined);

export const AgentChecklistOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('create_checklist'), name: ChecklistTitle.describe('The title of the new checklist.') }),
  z
    .object({
      op: z.literal('add_item'),
      checklistId: ChecklistId.optional().describe('The checklist id (from get_item). Give checklistId or checklistName, only one of the two.'),
      checklistName: ChecklistTitle.optional().describe('The title of the task checklist, also one created earlier in this same call. Give checklistId or checklistName, only one of the two.'),
      text: ChecklistItemText.describe('The text of the new item (born unchecked, at the end).'),
    })
    .refine(hasOneChecklistLocator, { error: 'Provide either checklistId or checklistName, only one of the two.', path: ['checklistId'] }),
  z.object({ op: z.literal('rename_item'), itemId: ChecklistItemId.describe('The item id (from get_item).'), text: ChecklistItemText }),
  z.object({ op: z.literal('set_item_checked'), itemId: ChecklistItemId.describe('The item id (from get_item).'), checked: z.boolean() }),
]);
export type AgentChecklistOp = z.infer<typeof AgentChecklistOp>;

export const AgentUpdateChecklistInput = z.object({
  expectedRevision: ExpectedRevision,
  ops: z
    .array(AgentChecklistOp)
    .min(1)
    .max(AGENT_CHECKLIST_OPS_MAX)
    .describe(`1 to ${String(AGENT_CHECKLIST_OPS_MAX)} operations, applied in order, all or nothing.`),
});
export type AgentUpdateChecklistInput = z.input<typeof AgentUpdateChecklistInput>;

export const AgentChecklistOpResult = z.object({
  op: AgentChecklistOperation,
  checklistId: ChecklistId,
  itemId: ChecklistItemId.nullable(),
  changed: z.boolean(),
});
export type AgentChecklistOpResult = z.infer<typeof AgentChecklistOpResult>;

export const AgentUpdateChecklistResponse = z.object({
  id: TaskId,
  ref: TaskRef,
  revision: TaskRevision,
  results: z.array(AgentChecklistOpResult).min(1).max(AGENT_CHECKLIST_OPS_MAX),
});
export type AgentUpdateChecklistResponse = z.infer<typeof AgentUpdateChecklistResponse>;

export const AgentSetTaskParentInput = z.object({
  expectedRevision: ExpectedRevision,
  parentTaskId: TaskId.nullable(),
});
export type AgentSetTaskParentInput = z.input<typeof AgentSetTaskParentInput>;

export const AgentSetTaskParentResponse = z.object({
  id: TaskId,
  ref: TaskRef,
  revision: TaskRevision,
  parentTaskId: TaskId.nullable(),
  parentRef: TaskRef.nullable(),
});
export type AgentSetTaskParentResponse = z.infer<typeof AgentSetTaskParentResponse>;
