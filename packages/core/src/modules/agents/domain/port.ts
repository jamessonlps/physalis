import type {
  AgentAddReminderInput,
  AgentAddReminderResponse,
  AgentAttachFileInput,
  AgentAttachFileResponse,
  AgentBeginUploadInput,
  AgentDownloadTicket,
  AgentFileReadInput,
  AgentFileText,
  AgentUploadTicket,
  AgentDetachFileInput,
  AgentDetachFileResponse,
  AgentLinkDocInput,
  AgentLinkDocResponse,
  AgentLinkTasksInput,
  AgentLinkTasksResponse,
  AgentRemoveReminderInput,
  AgentRemoveReminderResponse,
  AgentSetTaskRecurrenceInput,
  AgentSetTaskRecurrenceResponse,
  AgentUnlinkDocInput,
  AgentUnlinkDocResponse,
  AgentUnlinkTasksInput,
  AgentUnlinkTasksResponse,
  AgentSetTaskFieldsInput,
  AgentSetTaskFieldsResponse,
  AgentSetTaskParentInput,
  AgentSetTaskParentResponse,
  AgentSetTaskTagsInput,
  AgentSetTaskTagsResponse,
  AgentUpdateChecklistInput,
  AgentUpdateChecklistResponse,
  AgentUploadAttachmentInput,
  ApproveOauthRequestInput,
  BeginImportInput,
  CreateCommentInput,
  CreateConnectionInput,
  ConnectionAuth,
  ConnectionSummary,
  ExecutionContextInput,
  FinishImportInput,
  GetLatestImportOutput,
  ListPlansInput,
  ListPlansOutput,
  ListSessionWritesInput,
  ListSessionWritesOutput,
  ListWorkPeriodsInput,
  ListWorkPeriodsOutput,
  McpSessionView,
  OauthRequestView,
  PlanOutput,
  ProposePlanInput,
  RecordImportNoteInput,
  RequestImportRetryInput,
  UndoAgentSessionPreview,
  UpdateConnectionInput,
  WorkPeriodOutput,
} from '@physalis/contracts';

import type { AgentUploadByTicketInput } from './agent-attachments.ts';
import type {
  AgentContentResult,
  AgentDownload,
  ApproveOauthRequestResult,
  BeginImportResult,
  ConnectionResult,
  CreateConnectionResult,
  DenyOauthRequestResult,
  FinishImportResult,
  NewOauthRequest,
  OauthClientRecord,
  OauthTokenOutcome,
  PlanDecisionResult,
  ProposePlanResult,
  RecordImportNoteResult,
  RegisteredOauthClient,
  RequestImportRetryResult,
  UndoAgentSessionResult,
} from './results.ts';
import type { AddCommentResult } from '../../task-content/domain/results.ts';

export interface AgentsCoreBase {
  createConnection(context: ExecutionContextInput, input: CreateConnectionInput, idempotencyKey: string, now: Date): Promise<CreateConnectionResult>;
  listConnections(context: ExecutionContextInput, now: Date): Promise<ConnectionSummary[]>;
  getConnection(context: ExecutionContextInput, connectionId: string, now: Date): Promise<ConnectionSummary>;
  updateConnection(context: ExecutionContextInput, connectionId: string, input: UpdateConnectionInput, idempotencyKey: string, now: Date): Promise<ConnectionResult>;
  revokeConnection(context: ExecutionContextInput, connectionId: string, idempotencyKey: string, now: Date): Promise<ConnectionResult>;
  authenticateMcpToken(token: string, now: Date): Promise<ConnectionAuth | null>;
  registerOauthClient(input: { readonly clientName: string; readonly redirectUris: readonly string[] }, now: Date): Promise<RegisteredOauthClient>;
  findOauthClient(clientId: string, now: Date): Promise<OauthClientRecord | null>;
  storeOauthMetadataClient(
    input: { readonly clientId: string; readonly clientName: string; readonly redirectUris: readonly string[]; readonly cacheSeconds: number },
    now: Date,
  ): Promise<OauthClientRecord>;
  createOauthRequest(input: NewOauthRequest, now: Date): Promise<string>;
  getOauthRequest(context: ExecutionContextInput, requestId: string, browserBinding: string, now: Date): Promise<OauthRequestView>;
  approveOauthRequest(
    context: ExecutionContextInput,
    requestId: string,
    browserBinding: string,
    input: ApproveOauthRequestInput,
    idempotencyKey: string,
    now: Date,
  ): Promise<ApproveOauthRequestResult>;
  denyOauthRequest(context: ExecutionContextInput, requestId: string, browserBinding: string, idempotencyKey: string, now: Date): Promise<DenyOauthRequestResult>;
  exchangeOauthCode(
    input: { readonly clientId: string; readonly code: string; readonly codeVerifier: string; readonly redirectUri: string; readonly resource: string | null },
    now: Date,
  ): Promise<OauthTokenOutcome>;
  refreshOauthTokens(input: { readonly clientId: string; readonly refreshToken: string; readonly resource: string | null }, now: Date): Promise<OauthTokenOutcome>;
  revokeOauthToken(token: string, now: Date): Promise<void>;
  authenticateOauthAccessToken(token: string, resource: string, now: Date): Promise<ConnectionAuth | null>;
  listWorkPeriods(context: ExecutionContextInput, connectionId: string, input: ListWorkPeriodsInput, now: Date): Promise<ListWorkPeriodsOutput>;
  getWorkPeriod(context: ExecutionContextInput, sessionId: string, now: Date): Promise<WorkPeriodOutput>;
  readAgentSessionView(context: ExecutionContextInput, now: Date): Promise<McpSessionView>;
  previewUndoAgentSession(context: ExecutionContextInput, sessionId: string): Promise<UndoAgentSessionPreview>;
  undoAgentSession(context: ExecutionContextInput, sessionId: string, idempotencyKey: string, now?: Date): Promise<UndoAgentSessionResult>;
  addAgentComment(
    context: ExecutionContextInput,
    taskId: string,
    input: CreateCommentInput,
    idempotencyKey: string,
    now?: Date,
  ): Promise<AddCommentResult>;
  agentSetTaskTags(
    context: ExecutionContextInput,
    taskId: string,
    input: AgentSetTaskTagsInput,
    idempotencyKey: string,
    now?: Date,
  ): Promise<AgentContentResult<AgentSetTaskTagsResponse>>;
  agentSetTaskFields(
    context: ExecutionContextInput,
    taskId: string,
    input: AgentSetTaskFieldsInput,
    idempotencyKey: string,
    now?: Date,
  ): Promise<AgentContentResult<AgentSetTaskFieldsResponse>>;
  agentUpdateChecklist(
    context: ExecutionContextInput,
    taskId: string,
    input: AgentUpdateChecklistInput,
    idempotencyKey: string,
    now?: Date,
  ): Promise<AgentContentResult<AgentUpdateChecklistResponse>>;
  agentSetTaskParent(
    context: ExecutionContextInput,
    taskId: string,
    input: AgentSetTaskParentInput,
    idempotencyKey: string,
    now?: Date,
  ): Promise<AgentContentResult<AgentSetTaskParentResponse>>;
  agentLinkTasks(
    context: ExecutionContextInput,
    taskId: string,
    input: AgentLinkTasksInput,
    idempotencyKey: string,
    now?: Date,
  ): Promise<AgentContentResult<AgentLinkTasksResponse>>;
  agentUnlinkTasks(
    context: ExecutionContextInput,
    taskId: string,
    input: AgentUnlinkTasksInput,
    idempotencyKey: string,
    now?: Date,
  ): Promise<AgentContentResult<AgentUnlinkTasksResponse>>;
  agentLinkDoc(
    context: ExecutionContextInput,
    taskId: string,
    input: AgentLinkDocInput,
    idempotencyKey: string,
    now?: Date,
  ): Promise<AgentContentResult<AgentLinkDocResponse>>;
  agentUnlinkDoc(
    context: ExecutionContextInput,
    taskId: string,
    input: AgentUnlinkDocInput,
    idempotencyKey: string,
    now?: Date,
  ): Promise<AgentContentResult<AgentUnlinkDocResponse>>;
  agentSetTaskRecurrence(
    context: ExecutionContextInput,
    taskId: string,
    input: AgentSetTaskRecurrenceInput,
    idempotencyKey: string,
    now?: Date,
  ): Promise<AgentContentResult<AgentSetTaskRecurrenceResponse>>;
  agentAddReminder(
    context: ExecutionContextInput,
    taskId: string,
    input: AgentAddReminderInput,
    idempotencyKey: string,
    now?: Date,
  ): Promise<AgentContentResult<AgentAddReminderResponse>>;
  agentRemoveReminder(
    context: ExecutionContextInput,
    taskId: string,
    input: AgentRemoveReminderInput,
    idempotencyKey: string,
    now?: Date,
  ): Promise<AgentContentResult<AgentRemoveReminderResponse>>;
  agentAttachFile(
    context: ExecutionContextInput,
    input: AgentAttachFileInput,
    idempotencyKey: string,
    now?: Date,
  ): Promise<AgentContentResult<AgentAttachFileResponse>>;
  agentDetachFile(
    context: ExecutionContextInput,
    input: AgentDetachFileInput,
    idempotencyKey: string,
    now?: Date,
  ): Promise<AgentContentResult<AgentDetachFileResponse>>;
  agentUploadAttachment(
    context: ExecutionContextInput,
    input: AgentUploadAttachmentInput,
    idempotencyKey: string,
    now?: Date,
  ): Promise<AgentContentResult<AgentAttachFileResponse>>;
  agentBeginUpload(context: ExecutionContextInput, input: AgentBeginUploadInput, now?: Date): Promise<AgentUploadTicket>;
  agentUploadByTicket(
    ticket: string,
    input: AgentUploadByTicketInput,
    options: { readonly traceId: string | null; readonly now: Date },
  ): Promise<AgentAttachFileResponse | null>;
  agentBeginDownload(context: ExecutionContextInput, input: AgentFileReadInput, now?: Date): Promise<AgentDownloadTicket>;
  agentDownloadByTicket(ticket: string, options: { readonly traceId: string | null; readonly now: Date }): Promise<AgentDownload | null>;
  agentReadFileText(context: ExecutionContextInput, input: AgentFileReadInput): Promise<AgentFileText>;
  proposePlan(context: ExecutionContextInput, input: ProposePlanInput, idempotencyKey: string, now?: Date): Promise<ProposePlanResult>;
  getPlan(context: ExecutionContextInput, planId: string, now?: Date): Promise<PlanOutput>;
  beginImport(context: ExecutionContextInput, input: BeginImportInput, idempotencyKey: string, now?: Date): Promise<BeginImportResult>;
  recordImportNote(context: ExecutionContextInput, input: RecordImportNoteInput, idempotencyKey: string, now?: Date): Promise<RecordImportNoteResult>;
  finishImport(context: ExecutionContextInput, input: FinishImportInput, idempotencyKey: string, now?: Date): Promise<FinishImportResult>;
}

export interface AgentsCoreApi {
  listSessionWrites(context: ExecutionContextInput, sessionId: string, input: ListSessionWritesInput): Promise<ListSessionWritesOutput>;
  listPlans(context: ExecutionContextInput, input: ListPlansInput, now?: Date): Promise<ListPlansOutput>;
  approvePlan(context: ExecutionContextInput, planId: string, idempotencyKey: string, now?: Date): Promise<PlanDecisionResult>;
  rejectPlan(context: ExecutionContextInput, planId: string, idempotencyKey: string, now?: Date): Promise<PlanDecisionResult>;
  getLatestImport(context: ExecutionContextInput, now?: Date): Promise<GetLatestImportOutput>;
  requestImportRetry(context: ExecutionContextInput, input: RequestImportRetryInput, idempotencyKey: string): Promise<RequestImportRetryResult>;
}

export interface AgentsCore extends AgentsCoreBase, AgentsCoreApi {}
