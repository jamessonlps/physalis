import './zod-runtime.ts';
import { z } from 'zod';
import { TagId, TaskId, TaskRef } from './ids.ts';

export const CATEGORY_COLORS = ['gray', 'brown', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'red'] as const;
export const CategoryColor = z.enum(CATEGORY_COLORS);
export type CategoryColor = z.infer<typeof CategoryColor>;

export const TAG_NAME_MAX = 40;
export const TAG_IDS_MAX = 50;

export const TagName = z.string().trim().min(1).max(TAG_NAME_MAX);

export const Tag = z.object({ id: TagId, name: z.string(), color: CategoryColor });
export type Tag = z.infer<typeof Tag>;

export const TagUsage = Tag.extend({ taskCount: z.int().min(0) });
export type TagUsage = z.infer<typeof TagUsage>;

export const ListTagsOutput = z.object({ items: z.array(TagUsage) });
export type ListTagsOutput = z.infer<typeof ListTagsOutput>;

export const TaskTagsOutput = z.object({ items: z.array(Tag) });
export type TaskTagsOutput = z.infer<typeof TaskTagsOutput>;

export const CreateTagInput = z.object({ name: TagName, color: CategoryColor });
export type CreateTagInput = z.input<typeof CreateTagInput>;
export type ParsedCreateTagInput = z.output<typeof CreateTagInput>;

export const CreateTagResponse = Tag;
export type CreateTagResponse = Tag;

export const UpdateTagFields = z.object({ name: TagName.optional(), color: CategoryColor.optional() });
export type UpdateTagFields = z.input<typeof UpdateTagFields>;

export function hasTagChanges(value: { name?: string | undefined; color?: string | undefined }): boolean {
  return value.name !== undefined || value.color !== undefined;
}

export const UpdateTagInput = UpdateTagFields.refine(hasTagChanges, { error: 'Provide name, color, or both.' });
export type UpdateTagInput = z.input<typeof UpdateTagInput>;

export const UpdateTagResponse = Tag;
export type UpdateTagResponse = Tag;

export const DeleteTagResponse = z.object({ id: TagId });
export type DeleteTagResponse = z.infer<typeof DeleteTagResponse>;

export const SetTaskTagsInput = z.object({ tagIds: z.array(TagId).max(TAG_IDS_MAX) });
export type SetTaskTagsInput = z.input<typeof SetTaskTagsInput>;
export type ParsedSetTaskTagsInput = z.output<typeof SetTaskTagsInput>;

export const SetTaskTagsResponse = z.object({ id: TaskId, ref: TaskRef, tagIds: z.array(TagId).max(TAG_IDS_MAX) });
export type SetTaskTagsResponse = z.infer<typeof SetTaskTagsResponse>;
