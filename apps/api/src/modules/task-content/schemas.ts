import {
  AddChecklistItemInput,
  Checklist,
  Comment,
  CreateChecklistInput,
  CreateCommentInput,
  CreateFieldInput,
  CreateTagInput,
  DeleteChecklistResponse,
  DeleteCommentResponse,
  DeleteFieldResponse,
  DeleteTagResponse,
  FieldDef,
  ListChecklistsOutput,
  ListCommentsOutput,
  ListFieldsOutput,
  ListTagsOutput,
  RenameChecklistInput,
  ReorderChecklistItemsInput,
  SetTaskTagsInput,
  SetTaskTagsResponse,
  Tag,
  TaskTagsOutput,
  UpdateChecklistItemFields,
  UpdateCommentInput,
  UpdateFieldInput,
  UpdateTagFields,
} from '@physalis/contracts';
import { z } from '@hono/zod-openapi';

export const TagSchema = Tag.extend({}).openapi('Tag');
export const ListTagsOutputSchema = ListTagsOutput.extend({}).openapi('ListTagsOutput');
export const CreateTagInputSchema = CreateTagInput.extend({}).openapi('CreateTagInput');
export const UpdateTagBodySchema = UpdateTagFields.extend({}).openapi('UpdateTagBody');
export const DeleteTagResponseSchema = DeleteTagResponse.extend({}).openapi('DeleteTagResponse');
export const TaskTagsOutputSchema = TaskTagsOutput.extend({}).openapi('TaskTagsOutput');
export const SetTaskTagsBodySchema = SetTaskTagsInput.extend({}).openapi('SetTaskTagsBody');
export const SetTaskTagsResponseSchema = SetTaskTagsResponse.extend({}).openapi('SetTaskTagsResponse');
export const FieldDefSchema = FieldDef.extend({}).openapi('FieldDef');
export const ListFieldsOutputSchema = ListFieldsOutput.extend({}).openapi('ListFieldsOutput');
export const CreateFieldInputSchema = CreateFieldInput.extend({}).openapi('CreateFieldInput');
export const UpdateFieldBodySchema = UpdateFieldInput.extend({}).openapi('UpdateFieldBody');
export const DeleteFieldResponseSchema = DeleteFieldResponse.extend({}).openapi('DeleteFieldResponse');
export const CommentSchema = Comment.extend({}).openapi('Comment');
export const ListCommentsOutputSchema = ListCommentsOutput.extend({}).openapi('ListCommentsOutput');
export const CreateCommentBodySchema = CreateCommentInput.extend({}).openapi('CreateCommentBody');
export const UpdateCommentBodySchema = UpdateCommentInput.extend({}).openapi('UpdateCommentBody');
export const DeleteCommentResponseSchema = DeleteCommentResponse.extend({}).openapi('DeleteCommentResponse');
export const ChecklistSchema = Checklist.extend({}).openapi('Checklist');
export const ListChecklistsOutputSchema = ListChecklistsOutput.extend({ items: z.array(ChecklistSchema) }).openapi('ListChecklistsOutput');
export const CreateChecklistBodySchema = CreateChecklistInput.extend({}).openapi('CreateChecklistBody');
export const RenameChecklistBodySchema = RenameChecklistInput.extend({}).openapi('RenameChecklistBody');
export const AddChecklistItemBodySchema = AddChecklistItemInput.extend({}).openapi('AddChecklistItemBody');
export const UpdateChecklistItemBodySchema = UpdateChecklistItemFields.extend({}).openapi('UpdateChecklistItemBody');
export const ReorderChecklistItemsBodySchema = ReorderChecklistItemsInput.extend({}).openapi('ReorderChecklistItemsBody');
export const DeleteChecklistResponseSchema = DeleteChecklistResponse.extend({}).openapi('DeleteChecklistResponse');
