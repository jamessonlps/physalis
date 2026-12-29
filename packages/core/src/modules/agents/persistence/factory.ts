import { authenticateMcpToken, createConnection, getConnection, listConnections, revokeConnection, updateConnection } from './connections.ts';
import { findOauthClient, registerOauthClient, storeOauthMetadataClient } from './oauth-clients.ts';
import { approveOauthRequest, createOauthRequest, denyOauthRequest, exchangeOauthCode, getOauthRequest } from './oauth-grants.ts';
import { authenticateOauthAccessToken, refreshOauthTokens, revokeOauthToken } from './oauth-tokens.ts';
import { readAgentSessionView } from './session-view.ts';
import { getWorkPeriod, listWorkPeriods } from './work-periods.ts';
import { previewUndoAgentSession, undoAgentSession } from './undo-session.ts';
import { listSessionWrites } from './session-writes.ts';
import { agentSetTaskFieldsOutcome, agentSetTaskParentOutcome, agentSetTaskTagsOutcome, agentUpdateChecklistOutcome } from './content-writes.ts';
import { proposePlanOutcome } from './propose-plan.ts';
import {
  agentAddReminderOutcome,
  agentLinkDocOutcome,
  agentLinkTasksOutcome,
  agentRemoveReminderOutcome,
  agentSetTaskRecurrenceOutcome,
  agentUnlinkDocOutcome,
  agentUnlinkTasksOutcome,
} from './task-writes.ts';
import { getPlan, listPlans } from './read-plans.ts';
import { approvePlanOutcome, rejectPlanOutcome } from './decide-plan.ts';
import { beginImportOutcome, finishImportOutcome, recordImportNoteOutcome } from './imports.ts';
import { getLatestImport, requestImportRetryOutcome } from './import-retry.ts';
import {
  agentAttachFileOutcome,
  agentBeginUpload,
  agentDetachFileOutcome,
  agentUploadAttachmentOutcome,
  agentUploadByTicket,
} from './attachment-writes.ts';
import { agentBeginDownload, agentDownloadByTicket, agentReadFileText } from './attachment-reads.ts';
import type { ObjectStorage } from '../../files/index.ts';
import { addAgentCommentOutcome } from '../../task-content/index.ts';
import type { AgentsCore } from '../domain/port.ts';
import type { CoreDeps } from '../../../shared/persistence/index.ts';

export function createAgentsCore({
  db,
  indexing,
  jobQueue,
  storage,
}: Pick<CoreDeps, 'db' | 'indexing' | 'jobQueue'> & { readonly storage?: ObjectStorage | undefined }): AgentsCore {
  return {
    createConnection: (context, input, idempotencyKey, now) => createConnection(db, context, input, idempotencyKey, now),
    listConnections: (context, now) => listConnections(db, context, now),
    getConnection: (context, connectionId, now) => getConnection(db, context, connectionId, now),
    updateConnection: (context, connectionId, input, idempotencyKey, now) => updateConnection(db, context, connectionId, input, idempotencyKey, now),
    revokeConnection: (context, connectionId, idempotencyKey, now) => revokeConnection(db, context, connectionId, idempotencyKey, now),
    authenticateMcpToken: (token, now) => authenticateMcpToken(db, token, now),
    registerOauthClient: (input, now) => registerOauthClient(db, input, now),
    findOauthClient: (clientId, now) => findOauthClient(db, clientId, now),
    storeOauthMetadataClient: (input, now) => storeOauthMetadataClient(db, input, now),
    createOauthRequest: (input, now) => createOauthRequest(db, input, now),
    getOauthRequest: (context, requestId, browserBinding, now) => getOauthRequest(db, context, requestId, browserBinding, now),
    approveOauthRequest: (context, requestId, browserBinding, input, idempotencyKey, now) =>
      approveOauthRequest(db, context, requestId, browserBinding, input, idempotencyKey, now),
    denyOauthRequest: (context, requestId, browserBinding, idempotencyKey, now) => denyOauthRequest(db, context, requestId, browserBinding, idempotencyKey, now),
    exchangeOauthCode: (input, now) => exchangeOauthCode(db, input, now),
    refreshOauthTokens: (input, now) => refreshOauthTokens(db, input, now),
    revokeOauthToken: (token, now) => revokeOauthToken(db, token, now),
    authenticateOauthAccessToken: (token, resource, now) => authenticateOauthAccessToken(db, token, resource, now),
    listWorkPeriods: (context, connectionId, input, now) => listWorkPeriods(db, context, connectionId, input, now),
    getWorkPeriod: (context, sessionId, now) => getWorkPeriod(db, context, sessionId, now),
    readAgentSessionView: (context, now) => readAgentSessionView(db, context, now),
    previewUndoAgentSession: (context, sessionId) => previewUndoAgentSession(db, context, sessionId),
    undoAgentSession: (context, sessionId, idempotencyKey, now) => undoAgentSession(db, context, sessionId, idempotencyKey, now, indexing, jobQueue),
    listSessionWrites: (context, sessionId, input) => listSessionWrites(db, context, sessionId, input),
    addAgentComment: (context, taskId, input, idempotencyKey, now) => addAgentCommentOutcome(db, context, taskId, input, idempotencyKey, now, indexing),
    agentSetTaskTags: (context, taskId, input, idempotencyKey, now) => agentSetTaskTagsOutcome(db, context, taskId, input, idempotencyKey, now),
    agentSetTaskFields: (context, taskId, input, idempotencyKey, now) => agentSetTaskFieldsOutcome(db, context, taskId, input, idempotencyKey, now),
    agentUpdateChecklist: (context, taskId, input, idempotencyKey, now) => agentUpdateChecklistOutcome(db, context, taskId, input, idempotencyKey, now),
    agentSetTaskParent: (context, taskId, input, idempotencyKey, now) => agentSetTaskParentOutcome(db, context, taskId, input, idempotencyKey, now, indexing),
    agentLinkTasks: (context, taskId, input, idempotencyKey, now) => agentLinkTasksOutcome(db, context, taskId, input, idempotencyKey, now),
    agentUnlinkTasks: (context, taskId, input, idempotencyKey, now) => agentUnlinkTasksOutcome(db, context, taskId, input, idempotencyKey, now),
    agentLinkDoc: (context, taskId, input, idempotencyKey, now) => agentLinkDocOutcome(db, context, taskId, input, idempotencyKey, now),
    agentUnlinkDoc: (context, taskId, input, idempotencyKey, now) => agentUnlinkDocOutcome(db, context, taskId, input, idempotencyKey, now),
    agentSetTaskRecurrence: (context, taskId, input, idempotencyKey, now) => agentSetTaskRecurrenceOutcome(db, context, taskId, input, idempotencyKey, now),
    agentAddReminder: (context, taskId, input, idempotencyKey, now) => agentAddReminderOutcome(db, context, taskId, input, idempotencyKey, now),
    agentRemoveReminder: (context, taskId, input, idempotencyKey, now) => agentRemoveReminderOutcome(db, context, taskId, input, idempotencyKey, now),
    agentAttachFile: (context, input, idempotencyKey, now) => agentAttachFileOutcome(db, context, input, idempotencyKey, now),
    agentDetachFile: (context, input, idempotencyKey, now) => agentDetachFileOutcome(db, context, input, idempotencyKey, now),
    agentUploadAttachment: (context, input, idempotencyKey, now) => agentUploadAttachmentOutcome(db, storage, context, input, idempotencyKey, now),
    agentBeginUpload: (context, input, now) => agentBeginUpload(db, storage, context, input, now),
    agentUploadByTicket: (ticket, input, options) => agentUploadByTicket(db, storage, ticket, input, options),
    agentBeginDownload: (context, input, now) => agentBeginDownload(db, storage, context, input, now),
    agentDownloadByTicket: (ticket, options) => agentDownloadByTicket(db, storage, ticket, options),
    agentReadFileText: (context, input) => agentReadFileText(db, context, input),
    proposePlan: (context, input, idempotencyKey, now) => proposePlanOutcome(db, context, input, idempotencyKey, now),
    getPlan: (context, planId, now) => getPlan(db, context, planId, now),
    listPlans: (context, input, now) => listPlans(db, context, input, now),
    approvePlan: (context, planId, idempotencyKey, now) => approvePlanOutcome(db, context, planId, idempotencyKey, now, indexing),
    rejectPlan: (context, planId, idempotencyKey, now) => rejectPlanOutcome(db, context, planId, idempotencyKey, now),
    beginImport: (context, input, idempotencyKey, now) => beginImportOutcome(db, context, input, idempotencyKey, now),
    recordImportNote: (context, input, idempotencyKey, now) => recordImportNoteOutcome(db, context, input, idempotencyKey, now),
    finishImport: (context, input, idempotencyKey, now) => finishImportOutcome(db, context, input, idempotencyKey, now),
    getLatestImport: (context, now) => getLatestImport(db, context, now),
    requestImportRetry: (context, input, idempotencyKey) => requestImportRetryOutcome(db, jobQueue, context, input, idempotencyKey),
  };
}
