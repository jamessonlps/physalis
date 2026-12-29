import {
  CreateFolderInput,
  CreateFolderResponse,
  CreateListInput,
  CreateListResponse,
  CreateSpaceInput,
  CreateSpaceResponse,
  CreateStatusInput,
  CreateViewInput,
  DeleteStatusQuery,
  DeleteStatusResponse,
  DeleteViewResponse,
  FavoriteWriteResponse,
  HierarchyOutput,
  ListActorsOutput,
  ListFavoritesOutput,
  ListStatus,
  ListStatusesOutput,
  ListViewsOutput,
  MoveFolderInput,
  MoveFolderResponse,
  MoveListInput,
  MoveListResponse,
  RenameFolderResponse,
  RenameListResponse,
  RenameSpaceResponse,
  RenameStructureInput,
  ReorderSpaceInput,
  ReorderSpaceResponse,
  ReorderStatusInput,
  ReplaceStatusesInput,
  ReplaceStatusesResponse,
  SaveOriginViewInput,
  UpdateStatusFields,
  UpdateViewInput,
  View,
  ViewOptions,
} from '@physalis/contracts';
import { z } from '@hono/zod-openapi';

export const ListActorsOutputSchema = ListActorsOutput.extend({}).openapi('ListActorsOutput');
export const HierarchyOutputSchema = HierarchyOutput.extend({}).openapi('HierarchyOutput');
export const CreateSpaceInputSchema = CreateSpaceInput.extend({}).openapi('CreateSpaceInput');
export const CreateSpaceResponseSchema = CreateSpaceResponse.extend({}).openapi('CreateSpaceResponse');
export const CreateFolderInputSchema = CreateFolderInput.extend({}).openapi('CreateFolderInput');
export const CreateFolderResponseSchema = CreateFolderResponse.extend({}).openapi('CreateFolderResponse');
export const CreateListInputSchema = CreateListInput.extend({}).openapi('CreateListInput');
export const CreateListResponseSchema = CreateListResponse.extend({}).openapi('CreateListResponse');
export const RenameStructureBodySchema = RenameStructureInput.extend({}).openapi('RenameStructureBody');
export const RenameSpaceResponseSchema = RenameSpaceResponse.extend({}).openapi('RenameSpaceResponse');
export const RenameFolderResponseSchema = RenameFolderResponse.extend({}).openapi('RenameFolderResponse');
export const RenameListResponseSchema = RenameListResponse.extend({}).openapi('RenameListResponse');

export const ReorderSpaceBodySchema = ReorderSpaceInput.extend({}).openapi('ReorderSpaceBody');
export const ReorderSpaceResponseSchema = ReorderSpaceResponse.extend({}).openapi('ReorderSpaceResponse');
export const MoveFolderBodySchema = MoveFolderInput.extend({}).openapi('MoveFolderBody');
export const MoveFolderResponseSchema = MoveFolderResponse.extend({}).openapi('MoveFolderResponse');
export const MoveListBodySchema = MoveListInput.extend({}).openapi('MoveListBody');
export const MoveListResponseSchema = MoveListResponse.extend({}).openapi('MoveListResponse');
export const ListStatusSchema = ListStatus.extend({}).openapi('ListStatus');
export const ListStatusesOutputSchema = ListStatusesOutput.extend({}).openapi('ListStatusesOutput');
export const CreateStatusInputSchema = CreateStatusInput.extend({}).openapi('CreateStatusInput');
export const UpdateStatusBodySchema = UpdateStatusFields.extend({}).openapi('UpdateStatusBody');
export const ReorderStatusInputSchema = ReorderStatusInput.extend({}).openapi('ReorderStatusInput');
export const DeleteStatusQuerySchema = DeleteStatusQuery.extend({});
export const DeleteStatusResponseSchema = DeleteStatusResponse.extend({}).openapi('DeleteStatusResponse');
export const ReplaceStatusesInputSchema = ReplaceStatusesInput.extend({}).openapi('ReplaceStatusesInput');
export const ReplaceStatusesResponseSchema = ReplaceStatusesResponse.extend({}).openapi('ReplaceStatusesResponse');
export const ViewOptionsSchema = ViewOptions.extend({}).openapi('ViewOptions');
export const ViewSchema = View.extend({ options: ViewOptionsSchema }).openapi('View');
export const ListViewsOutputSchema = ListViewsOutput.extend({ items: z.array(ViewSchema) }).openapi('ListViewsOutput');
export const CreateViewInputSchema = CreateViewInput.extend({ options: ViewOptionsSchema }).openapi('CreateViewInput');
export const UpdateViewBodySchema = UpdateViewInput.extend({ options: ViewOptionsSchema.optional() }).openapi('UpdateViewBody');
export const SaveOriginViewInputSchema = SaveOriginViewInput.extend({ options: ViewOptionsSchema }).openapi('SaveOriginViewInput');
export const DeleteViewResponseSchema = DeleteViewResponse.extend({}).openapi('DeleteViewResponse');
export const ListFavoritesOutputSchema = ListFavoritesOutput.extend({}).openapi('ListFavoritesOutput');
export const FavoriteWriteResponseSchema = FavoriteWriteResponse.extend({}).openapi('FavoriteWriteResponse');
