import './zod-runtime.ts';
import { z } from 'zod';
import { ChecklistId, ChecklistItemId, TaskId } from './ids.ts';

export const CHECKLIST_TITLE_MAX = 200;
export const CHECKLIST_ITEM_MAX = 500;

export const CHECKLIST_OPERATIONS = [
  'create_checklist',
  'rename_checklist',
  'delete_checklist',
  'add_checklist_item',
  'update_checklist_item',
  'delete_checklist_item',
  'reorder_checklist_items',
] as const;
export const ChecklistOperation = z.enum(CHECKLIST_OPERATIONS);
export type ChecklistOperation = z.infer<typeof ChecklistOperation>;

export const ChecklistTitle = z.string().trim().min(1).max(CHECKLIST_TITLE_MAX);

export const ChecklistItemText = z.string().trim().min(1).max(CHECKLIST_ITEM_MAX);

export const ChecklistItem = z.object({ id: ChecklistItemId, text: z.string(), done: z.boolean() });
export type ChecklistItem = z.infer<typeof ChecklistItem>;

export const Checklist = z.object({ id: ChecklistId, title: z.string(), items: z.array(ChecklistItem) });
export type Checklist = z.infer<typeof Checklist>;

export const ChecklistProgress = z.object({ total: z.int().min(0), closed: z.int().min(0) });
export type ChecklistProgress = z.infer<typeof ChecklistProgress>;

export const ListChecklistsOutput = z.object({ taskId: TaskId, items: z.array(Checklist) });
export type ListChecklistsOutput = z.infer<typeof ListChecklistsOutput>;

export const CreateChecklistInput = z.object({ title: ChecklistTitle });
export type CreateChecklistInput = z.input<typeof CreateChecklistInput>;

export const RenameChecklistInput = z.object({ title: ChecklistTitle });
export type RenameChecklistInput = z.input<typeof RenameChecklistInput>;

export const AddChecklistItemInput = z.object({ text: ChecklistItemText });
export type AddChecklistItemInput = z.input<typeof AddChecklistItemInput>;

export const UpdateChecklistItemFields = z.object({ text: ChecklistItemText.optional(), done: z.boolean().optional() });
export type UpdateChecklistItemFields = z.input<typeof UpdateChecklistItemFields>;

export function hasChecklistItemChanges(value: { text?: string | undefined; done?: boolean | undefined }): boolean {
  return value.text !== undefined || value.done !== undefined;
}

export const UpdateChecklistItemInput = UpdateChecklistItemFields.refine(hasChecklistItemChanges, {
  error: 'Provide text, done, or both.',
});
export type UpdateChecklistItemInput = z.input<typeof UpdateChecklistItemInput>;

export const ReorderChecklistItemsInput = z.object({ itemIds: z.array(ChecklistItemId) });
export type ReorderChecklistItemsInput = z.input<typeof ReorderChecklistItemsInput>;

export const CreateChecklistResponse = Checklist;
export type CreateChecklistResponse = Checklist;
export const RenameChecklistResponse = Checklist;
export type RenameChecklistResponse = Checklist;
export const AddChecklistItemResponse = Checklist;
export type AddChecklistItemResponse = Checklist;
export const UpdateChecklistItemResponse = Checklist;
export type UpdateChecklistItemResponse = Checklist;
export const DeleteChecklistItemResponse = Checklist;
export type DeleteChecklistItemResponse = Checklist;
export const ReorderChecklistItemsResponse = Checklist;
export type ReorderChecklistItemsResponse = Checklist;

export const DeleteChecklistResponse = z.object({ id: ChecklistId });
export type DeleteChecklistResponse = z.infer<typeof DeleteChecklistResponse>;
