import {
  GetLatestImportOutput,
  ImportJobOutput,
  ImportLinkOutput,
  ImportNoteOutput,
  RequestImportRetryResponse,
  ListPlansOutput,
  PlanDecisionResponse,
  PlanOutput,
  ConnectionSummary,
  CreateConnectionInput,
  CreateConnectionResponse,
  ListConnectionsOutput,
  ListSessionWritesOutput,
  ListWorkPeriodsOutput,
  UpdateConnectionInput,
  WorkPeriodOutput,
  UndoAgentSessionPreview,
  UndoAgentSessionResponse,
} from '@physalis/contracts';
import { z } from '@hono/zod-openapi';

export const ListSessionWritesOutputSchema = ListSessionWritesOutput.extend({}).openapi('ListSessionWritesOutput');

export const ConnectionSummarySchema = ConnectionSummary.extend({}).openapi('ConnectionSummary');

export const CreateConnectionInputSchema = CreateConnectionInput.extend({}).openapi('CreateConnectionInput');

export const UpdateConnectionInputSchema = UpdateConnectionInput.extend({}).openapi('UpdateConnectionInput');

export const CreateConnectionResponseSchema = CreateConnectionResponse.extend({ connection: ConnectionSummarySchema }).openapi('CreateConnectionResponse');

export const ListConnectionsOutputSchema = ListConnectionsOutput.extend({ items: z.array(ConnectionSummarySchema) }).openapi('ListConnectionsOutput');

export const WorkPeriodOutputSchema = WorkPeriodOutput.extend({}).openapi('WorkPeriod');

export const ListWorkPeriodsOutputSchema = ListWorkPeriodsOutput.extend({ items: z.array(WorkPeriodOutputSchema) }).openapi('ListWorkPeriodsOutput');

export const UndoAgentSessionPreviewSchema = UndoAgentSessionPreview.extend({}).openapi('UndoAgentSessionPreview');

export const UndoAgentSessionResponseSchema = UndoAgentSessionResponse.extend({}).openapi('UndoAgentSessionResponse');

export const PlanOutputSchema = PlanOutput.extend({}).openapi('PlanOutput');

export const ListPlansOutputSchema = ListPlansOutput.extend({ items: z.array(PlanOutputSchema) }).openapi('ListPlansOutput');

export const PlanDecisionResponseSchema = PlanDecisionResponse.extend({ plan: PlanOutputSchema }).openapi('PlanDecisionResponse');

export const ImportNoteOutputSchema = ImportNoteOutput.extend({}).openapi('ImportNoteOutput');

export const ImportLinkOutputSchema = ImportLinkOutput.extend({}).openapi('ImportLinkOutput');

export const ImportJobOutputSchema = ImportJobOutput.extend({ notes: z.array(ImportNoteOutputSchema), unresolvedLinks: z.array(ImportLinkOutputSchema) }).openapi('ImportJobOutput');

export const GetLatestImportOutputSchema = GetLatestImportOutput.extend({ job: z.union([ImportJobOutputSchema, z.null()]) }).openapi('GetLatestImportOutput');

export const RequestImportRetryResponseSchema = RequestImportRetryResponse.extend({}).openapi('RequestImportRetryResponse');
