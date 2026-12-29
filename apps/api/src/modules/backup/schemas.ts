import {
  BackupFolderListing,
  BackupFolderPath,
  BackupOverview,
  RequestDestinationValidationResponse,
  UpdateBackupDestinationInput,
  UpdateBackupDestinationResponse,
} from '@physalis/contracts';
import { z } from '@hono/zod-openapi';

export const BackupOverviewSchema = BackupOverview.extend({}).openapi('BackupOverview');

const [folderDestination, s3Destination] = UpdateBackupDestinationInput.options;

export const UpdateBackupDestinationInputSchema = z
  .discriminatedUnion('kind', [folderDestination.extend({}), s3Destination.extend({})])
  .openapi('UpdateBackupDestinationInput');

export const UpdateBackupDestinationResponseSchema = UpdateBackupDestinationResponse.extend({}).openapi('UpdateBackupDestinationResponse');

export const RequestDestinationValidationResponseSchema = RequestDestinationValidationResponse.extend({}).openapi('RequestDestinationValidationResponse');

export const BackupFolderListingSchema = BackupFolderListing.extend({}).openapi('BackupFolderListing');

export const BackupFolderQuerySchema = z.object({
  path: BackupFolderPath.default('').openapi({ description: 'The folder to list, relative to the backups root (empty is the root): segments with `/`, without `..`, without a leading slash, up to 200 characters.' }),
});
