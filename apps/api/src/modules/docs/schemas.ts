import {
  CreateDocInput,
  CreateDocResponse,
  DocOutput,
  DocSummary,
  ListDocsOutput,
  MoveDocInput,
  MoveDocResponse,
  RenameDocInput,
  RenameDocResponse,
  ListArchivedDocsOutput,
  RestoreDocResponse,
  ArchiveDocResponse,
  DeleteDocResponse,
  RestoreDocFromTrashResponse,
  PurgeTrashedDocResponse,
  DocRestoreOutcome,
  DocVersionOutput,
  ListDocVersionsOutput,
  RestoreDocVersionInput,
  RestoreDocVersionResponse,
} from '@physalis/contracts';
import { z } from '@hono/zod-openapi';

export const DocSummarySchema = DocSummary.extend({}).openapi('DocSummary');

export const DocOutputSchema = DocOutput.extend({}).openapi('DocOutput');

export const ListDocsOutputSchema = ListDocsOutput.extend({ items: z.array(DocSummarySchema) }).openapi('ListDocsOutput');

export const CreateDocInputSchema = CreateDocInput.extend({}).openapi('CreateDocInput');

export const CreateDocResponseSchema = CreateDocResponse.extend({}).openapi('CreateDocResponse');

export const RenameDocBodySchema = RenameDocInput.extend({}).openapi('RenameDocBody');

export const RenameDocResponseSchema = RenameDocResponse.extend({}).openapi('RenameDocResponse');

export const MoveDocBodySchema = MoveDocInput.extend({}).openapi('MoveDocBody');
export const MoveDocResponseSchema = MoveDocResponse.extend({}).openapi('MoveDocResponse');

export const RestoreDocResponseSchema = RestoreDocResponse.extend({}).openapi('RestoreDocResponse');

export const ListArchivedDocsOutputSchema = ListArchivedDocsOutput.extend({}).openapi('ListArchivedDocsOutput');

export const ArchiveDocResponseSchema = ArchiveDocResponse.extend({}).openapi('ArchiveDocResponse');

export const DeleteDocResponseSchema = DeleteDocResponse.extend({}).openapi('DeleteDocResponse');

export const RestoreDocFromTrashResponseSchema = RestoreDocFromTrashResponse.extend({}).openapi('RestoreDocFromTrashResponse');

export const PurgeTrashedDocResponseSchema = PurgeTrashedDocResponse.extend({}).openapi('PurgeTrashedDocResponse');

export const ListDocVersionsOutputSchema = ListDocVersionsOutput.extend({}).openapi('ListDocVersionsOutput');

export const DocVersionOutputSchema = DocVersionOutput.extend({}).openapi('DocVersionOutput');

export const RestoreDocVersionBodySchema = RestoreDocVersionInput.extend({}).openapi('RestoreDocVersionBody');

export const RestoreDocVersionResponseSchema = RestoreDocVersionResponse.extend({}).openapi('RestoreDocVersionResponse');

export const DocRestoreOutcomeSchema = DocRestoreOutcome.extend({}).openapi('DocRestoreOutcome');
