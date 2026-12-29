import './zod-runtime.ts';
import { z } from 'zod';
import { AiPolicy } from './ai.ts';
import { FolderId, ListId, SpaceId } from './ids.ts';

export const NAME_MAX_LENGTH = 200;

export const StructureName = z.string().trim().min(1).max(NAME_MAX_LENGTH);

export const CreateSpaceInput = z.object({ name: StructureName });
export type CreateSpaceInput = z.input<typeof CreateSpaceInput>;
export type ParsedCreateSpaceInput = z.output<typeof CreateSpaceInput>;

export const CreateSpaceResponse = z.object({ id: SpaceId });
export type CreateSpaceResponse = z.infer<typeof CreateSpaceResponse>;

export const FOLDER_MAX_DEPTH = 4;

export const FOLDER_TOO_DEEP = 'folder_too_deep';

export const FOLDER_OUTSIDE_SPACE = 'folder_outside_space';

export const CreateFolderInput = z.object({ spaceId: SpaceId, parentFolderId: FolderId.nullish(), name: StructureName });
export type CreateFolderInput = z.input<typeof CreateFolderInput>;
export type ParsedCreateFolderInput = z.output<typeof CreateFolderInput>;

export const CreateFolderResponse = z.object({ id: FolderId });
export type CreateFolderResponse = z.infer<typeof CreateFolderResponse>;

export const CreateListInput = z.object({
  spaceId: SpaceId,
  folderId: FolderId.nullish(),
  name: StructureName,
});
export type CreateListInput = z.input<typeof CreateListInput>;
export type ParsedCreateListInput = z.output<typeof CreateListInput>;

export const CreateListResponse = z.object({ id: ListId });
export type CreateListResponse = z.infer<typeof CreateListResponse>;

export const RenameStructureInput = z.object({ name: StructureName });
export type RenameStructureInput = z.input<typeof RenameStructureInput>;
export type ParsedRenameStructureInput = z.output<typeof RenameStructureInput>;

export const RenameSpaceResponse = z.object({ id: SpaceId, name: z.string() });
export type RenameSpaceResponse = z.infer<typeof RenameSpaceResponse>;

export const RenameFolderResponse = z.object({ id: FolderId, spaceId: SpaceId, name: z.string() });
export type RenameFolderResponse = z.infer<typeof RenameFolderResponse>;

export const RenameListResponse = z.object({ id: ListId, spaceId: SpaceId, folderId: FolderId.nullable(), name: z.string() });
export type RenameListResponse = z.infer<typeof RenameListResponse>;

export const FOLDER_CYCLE = 'folder_cycle';

export const AI_POLICY_CHANGE_UNCONFIRMED = 'ai_policy_change_unconfirmed';

export const AiPolicyChange = z
  .object({
    from: AiPolicy.describe('Policy of the space the item leaves, as the person saw it.'),
    to: AiPolicy.describe('Policy of the space the item goes to, as the person saw it.'),
  })
  .describe('The AI policy change the person confirmed; required when the move changes the policy, ignored otherwise.');
export type AiPolicyChange = z.infer<typeof AiPolicyChange>;

export const ReorderSpaceInput = z.object({
  beforeSpaceId: SpaceId.nullable().describe('The space that sits right before the moved one; null at the start.'),
  afterSpaceId: SpaceId.nullable().describe('The space that sits right after the moved one; null at the end.'),
});
export type ReorderSpaceInput = z.input<typeof ReorderSpaceInput>;
export type ParsedReorderSpaceInput = z.output<typeof ReorderSpaceInput>;

export const ReorderSpaceResponse = z.object({ id: SpaceId });
export type ReorderSpaceResponse = z.infer<typeof ReorderSpaceResponse>;

export const MoveFolderInput = z.object({
  spaceId: SpaceId.describe('Destination space.'),
  parentFolderId: FolderId.nullable().describe('Destination parent folder; null for the first level of the space.'),
  beforeFolderId: FolderId.nullable().describe('The sibling folder that sits right before the moved one; null at the start.'),
  afterFolderId: FolderId.nullable().describe('The sibling folder that sits right after the moved one; null at the end.'),
  aiPolicyChange: AiPolicyChange.nullish(),
});
export type MoveFolderInput = z.input<typeof MoveFolderInput>;
export type ParsedMoveFolderInput = z.output<typeof MoveFolderInput>;

export const MoveFolderResponse = z.object({ id: FolderId, spaceId: SpaceId, parentFolderId: FolderId.nullable() });
export type MoveFolderResponse = z.infer<typeof MoveFolderResponse>;

export const MoveListInput = z.object({
  spaceId: SpaceId.describe('Destination space.'),
  folderId: FolderId.nullable().describe('Destination folder; null directly in the space.'),
  beforeListId: ListId.nullable().describe('The sibling list that sits right before the moved one; null at the start.'),
  afterListId: ListId.nullable().describe('The sibling list that sits right after the moved one; null at the end.'),
  aiPolicyChange: AiPolicyChange.nullish(),
});
export type MoveListInput = z.input<typeof MoveListInput>;
export type ParsedMoveListInput = z.output<typeof MoveListInput>;

export const MoveListResponse = z.object({ id: ListId, spaceId: SpaceId, folderId: FolderId.nullable() });
export type MoveListResponse = z.infer<typeof MoveListResponse>;

export const AgentReorderSpaceInput = z.object({
  beforeSpaceId: ReorderSpaceInput.shape.beforeSpaceId.default(null),
  afterSpaceId: ReorderSpaceInput.shape.afterSpaceId.default(null),
});
export type AgentReorderSpaceInput = z.input<typeof AgentReorderSpaceInput>;
export type ParsedAgentReorderSpaceInput = z.output<typeof AgentReorderSpaceInput>;

export const AgentMoveFolderInput = z.object({
  spaceId: MoveFolderInput.shape.spaceId,
  parentFolderId: MoveFolderInput.shape.parentFolderId,
  beforeFolderId: MoveFolderInput.shape.beforeFolderId.default(null),
  afterFolderId: MoveFolderInput.shape.afterFolderId.default(null),
});
export type AgentMoveFolderInput = z.input<typeof AgentMoveFolderInput>;
export type ParsedAgentMoveFolderInput = z.output<typeof AgentMoveFolderInput>;

export const AgentMoveListInput = z.object({
  spaceId: MoveListInput.shape.spaceId,
  folderId: MoveListInput.shape.folderId,
  beforeListId: MoveListInput.shape.beforeListId.default(null),
  afterListId: MoveListInput.shape.afterListId.default(null),
});
export type AgentMoveListInput = z.input<typeof AgentMoveListInput>;
export type ParsedAgentMoveListInput = z.output<typeof AgentMoveListInput>;

export const AgentReorderSpaceResponse = ReorderSpaceResponse.extend({ changed: z.boolean() });
export type AgentReorderSpaceResponse = z.infer<typeof AgentReorderSpaceResponse>;

export const AgentMoveFolderResponse = MoveFolderResponse.extend({ changed: z.boolean() });
export type AgentMoveFolderResponse = z.infer<typeof AgentMoveFolderResponse>;

export const AgentMoveListResponse = MoveListResponse.extend({ changed: z.boolean() });
export type AgentMoveListResponse = z.infer<typeof AgentMoveListResponse>;
