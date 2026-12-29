import type {
  AddAttachmentResponse,
  Checklist,
  CreateCommentResponse,
  CreateFieldResponse,
  CreateTagResponse,
  CreateTaskDocLinkResponse,
  CreateTaskLinkResponse,
  DeleteChecklistResponse,
  DeleteCommentResponse,
  DeleteFieldResponse,
  DeleteTagResponse,
  DeleteTaskLinkResponse,
  RemoveAttachmentResponse,
  SetTaskFieldsResponse,
  SetTaskTagsResponse,
  UpdateCommentResponse,
  UpdateFieldResponse,
  UpdateTagResponse,
} from '@physalis/contracts';

export interface ChecklistResult {
  readonly response: Checklist;
  readonly replayed: boolean;
}

export interface DeleteChecklistResult {
  readonly response: DeleteChecklistResponse;
  readonly replayed: boolean;
}

export interface AddCommentResult {
  readonly response: CreateCommentResponse;
  readonly replayed: boolean;
}

export interface EditCommentResult {
  readonly response: UpdateCommentResponse;
  readonly replayed: boolean;
}

export interface DeleteCommentResult {
  readonly response: DeleteCommentResponse;
  readonly replayed: boolean;
}

export interface AddAttachmentResult {
  readonly response: AddAttachmentResponse;
  readonly replayed: boolean;
}

export interface RemoveAttachmentResult {
  readonly response: RemoveAttachmentResponse;
  readonly replayed: boolean;
}

export interface CreateTagResult {
  readonly response: CreateTagResponse;
  readonly replayed: boolean;
}

export interface UpdateTagResult {
  readonly response: UpdateTagResponse;
  readonly replayed: boolean;
}

export interface DeleteTagResult {
  readonly response: DeleteTagResponse;
  readonly replayed: boolean;
}

export interface CreateFieldResult {
  readonly response: CreateFieldResponse;
  readonly replayed: boolean;
}

export interface UpdateFieldResult {
  readonly response: UpdateFieldResponse;
  readonly replayed: boolean;
}

export interface DeleteFieldResult {
  readonly response: DeleteFieldResponse;
  readonly replayed: boolean;
}

export interface SetTaskTagsResult {
  readonly response: SetTaskTagsResponse;
  readonly replayed: boolean;
}

export interface SetTaskFieldsResult {
  readonly response: SetTaskFieldsResponse;
  readonly replayed: boolean;
}

export interface CreateTaskLinkResult {
  readonly response: CreateTaskLinkResponse;
  readonly replayed: boolean;
}

export interface DeleteTaskLinkResult {
  readonly response: DeleteTaskLinkResponse;
  readonly replayed: boolean;
}

export interface CreateTaskDocLinkResult {
  readonly response: CreateTaskDocLinkResponse;
  readonly replayed: boolean;
}

export interface DeleteTaskDocLinkResult {
  readonly response: DeleteTaskLinkResponse;
  readonly replayed: boolean;
}
