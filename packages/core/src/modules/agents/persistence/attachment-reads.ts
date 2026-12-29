import {
  AgentDownloadTicket,
  AgentFileReadInput,
  AgentFileText,
  forbidden,
  MCP_DOWNLOAD_TICKETS_LIMIT,
  MCP_DOWNLOAD_TICKETS_PER_TOKEN_MAX,
  McpFileSummary,
  validation,
  type ExecutionContext,
  type ExecutionContextInput,
} from '@physalis/contracts';
import { files, items, mcpDownloadTickets, connections, workspaceMembers, type Database } from '@physalis/db';
import { ATTRIBUTES, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, count, eq, gt, isNull, lte, or } from 'drizzle-orm';
import { z } from 'zod';
import { DomainFailure, parseContext, parseOrFail, StorageFailure, type ReadScope } from '../../../shared/domain/index.ts';
import { FEATURES, inTransaction, readTokenScope, spanAttributes, type Transaction } from '../../../shared/persistence/index.ts';
import { fileTextFromChunks, readPublishedFileChunks } from '../../brain/index.ts';
import type { ObjectStorage } from '../../files/index.ts';
import { readFileByIdOrRef } from '../../task-content/index.ts';
import { downloadTicketExpiresAt, generateMcpTicket, hashMcpTicket, isMcpTicket } from '../domain/agent-attachments.ts';
import type { AgentDownload } from '../domain/results.ts';
import { assertFileReachableByAgent } from './file-reach.ts';

const FileDetailsRow = z.object({
  id: z.uuid(),
  ref: z.string(),
  name: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int(),
  storageKey: z.string(),
});

interface ReachedFile {
  readonly summary: McpFileSummary;
  readonly storageKey: string;
}

async function reachFile(tx: Transaction, ctx: ExecutionContext, locator: string, scope: ReadScope): Promise<ReachedFile> {
  const found = await readFileByIdOrRef(tx, ctx.workspaceId, locator);
  await assertFileReachableByAgent(tx, ctx, scope, found);
  const [row] = await tx
    .select({ id: files.itemId, ref: items.ref, name: items.title, mimeType: files.mimeType, sizeBytes: files.sizeBytes, storageKey: files.storageKey })
    .from(files)
    .innerJoin(items, and(eq(items.workspaceId, files.workspaceId), eq(items.id, files.itemId)))
    .where(and(eq(files.workspaceId, ctx.workspaceId), eq(files.itemId, found.id)));
  const details = FileDetailsRow.parse(row);
  return {
    summary: McpFileSummary.parse({ id: details.id, ref: details.ref, name: details.name, mimeType: details.mimeType, sizeBytes: details.sizeBytes }),
    storageKey: details.storageKey,
  };
}

async function tokenScope(tx: Transaction, ctx: ExecutionContext): Promise<ReadScope> {
  const scope = await readTokenScope(tx, ctx);
  if (scope === null) throw new DomainFailure(forbidden());
  return scope;
}

async function isActiveToken(tx: Transaction, ctx: ExecutionContext, tokenId: string, now: Date, lock: boolean): Promise<boolean> {
  const query = tx
    .select({ id: connections.id })
    .from(connections)
    .innerJoin(workspaceMembers, and(eq(workspaceMembers.workspaceId, connections.workspaceId), eq(workspaceMembers.userId, connections.createdByUserId)))
    .where(
      and(
        eq(connections.workspaceId, ctx.workspaceId),
        eq(connections.id, tokenId),
        eq(connections.agentActorId, ctx.actorId),
        isNull(connections.revokedAt),
        or(isNull(connections.expiresAt), gt(connections.expiresAt, now)),
      ),
    );
  const [row] = await (lock ? query.for('no key update', { of: connections }) : query);
  return row !== undefined;
}

export function agentBeginDownload(
  db: Database,
  storage: ObjectStorage | undefined,
  context: ExecutionContextInput,
  input: AgentFileReadInput,
  now: Date = new Date(),
): Promise<AgentDownloadTicket> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.fileOpen, spanAttributes(ctx, FEATURES.attachments), async (span) => {
    const request = parseOrFail(AgentFileReadInput, input);
    return inTransaction(db, async (tx) => {
      if (ctx.tokenId === undefined || !(await isActiveToken(tx, ctx, ctx.tokenId, now, true))) throw new DomainFailure(forbidden());
      const { summary } = await reachFile(tx, ctx, request.fileRef, await tokenScope(tx, ctx));
      span.setAttribute(ATTRIBUTES.fileId, summary.id);
      span.setAttribute(ATTRIBUTES.fileSizeBytes, summary.sizeBytes);
      span.setAttribute(ATTRIBUTES.fileMimeType, summary.mimeType);
      if (storage === undefined) throw new StorageFailure('unavailable');
      const ofToken = and(eq(mcpDownloadTickets.workspaceId, ctx.workspaceId), eq(mcpDownloadTickets.tokenId, ctx.tokenId));
      await tx.delete(mcpDownloadTickets).where(and(ofToken, lte(mcpDownloadTickets.expiresAt, now)));
      const [pending] = await tx.select({ total: count() }).from(mcpDownloadTickets).where(ofToken);
      if (z.number().parse(pending?.total) >= MCP_DOWNLOAD_TICKETS_PER_TOKEN_MAX) {
        throw new DomainFailure(validation([{ path: ['fileRef'], code: MCP_DOWNLOAD_TICKETS_LIMIT }]));
      }
      const ticket = generateMcpTicket();
      const expiresAt = downloadTicketExpiresAt(now);
      await tx.insert(mcpDownloadTickets).values({
        workspaceId: ctx.workspaceId,
        tokenId: ctx.tokenId,
        agentActorId: ctx.actorId,
        fileItemId: summary.id,
        ticketHash: hashMcpTicket(ticket),
        createdAt: now,
        expiresAt,
      });
      return AgentDownloadTicket.parse({ ticket, expiresAt: expiresAt.toISOString(), file: summary });
    });
  });
}

const ClaimedDownloadRow = z.object({
  workspaceId: z.uuid(),
  tokenId: z.uuid(),
  agentActorId: z.uuid(),
  fileItemId: z.uuid(),
  expiresAt: z.date(),
});

export async function agentDownloadByTicket(
  db: Database,
  storage: ObjectStorage | undefined,
  ticket: string,
  options: { readonly traceId: string | null; readonly now: Date },
): Promise<AgentDownload | null> {
  const { now } = options;
  if (!isMcpTicket(ticket)) return null;
  const claimed = await inTransaction(db, async (tx) => {
    const [row] = await tx
      .delete(mcpDownloadTickets)
      .where(eq(mcpDownloadTickets.ticketHash, hashMcpTicket(ticket)))
      .returning({
        workspaceId: mcpDownloadTickets.workspaceId,
        tokenId: mcpDownloadTickets.tokenId,
        agentActorId: mcpDownloadTickets.agentActorId,
        fileItemId: mcpDownloadTickets.fileItemId,
        expiresAt: mcpDownloadTickets.expiresAt,
      });
    if (row === undefined) return null;
    const parsed = ClaimedDownloadRow.parse(row);
    return parsed.expiresAt.getTime() <= now.getTime() ? null : parsed;
  });
  if (claimed === null) return null;
  const ctx = parseContext({
    workspaceId: claimed.workspaceId,
    actorId: claimed.agentActorId,
    tokenId: claimed.tokenId,
    ...(options.traceId === null ? {} : { traceId: options.traceId }),
  });
  return withSpan(SPAN_NAMES.fileOpen, spanAttributes(ctx, FEATURES.attachments), async (span) => {
    const reached = await inTransaction(db, async (tx) => {
      if (!(await isActiveToken(tx, ctx, claimed.tokenId, now, false))) return null;
      return reachFile(tx, ctx, claimed.fileItemId, await tokenScope(tx, ctx));
    });
    if (reached === null) return null;
    const { summary, storageKey } = reached;
    span.setAttribute(ATTRIBUTES.fileId, summary.id);
    span.setAttribute(ATTRIBUTES.fileSizeBytes, summary.sizeBytes);
    span.setAttribute(ATTRIBUTES.fileMimeType, summary.mimeType);
    if (storage === undefined) throw new StorageFailure('unavailable');
    const object = await storage.get(storageKey);
    if (object.sizeBytes !== summary.sizeBytes) {
      await object.body.cancel();
      throw new StorageFailure('unavailable');
    }
    return { file: summary, body: object.body };
  });
}

export function agentReadFileText(db: Database, context: ExecutionContextInput, input: AgentFileReadInput): Promise<AgentFileText> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.fileOpen, spanAttributes(ctx, FEATURES.attachments), async (span) => {
    const request = parseOrFail(AgentFileReadInput, input);
    return inTransaction(db, async (tx) => {
      const { summary } = await reachFile(tx, ctx, request.fileRef, await tokenScope(tx, ctx));
      span.setAttribute(ATTRIBUTES.fileId, summary.id);
      span.setAttribute(ATTRIBUTES.fileSizeBytes, summary.sizeBytes);
      span.setAttribute(ATTRIBUTES.fileMimeType, summary.mimeType);
      const published = await readPublishedFileChunks(tx, ctx.workspaceId, summary.id);
      const { extraction, truncated, text } = fileTextFromChunks({ ref: summary.ref, name: summary.name }, published.chunks);
      return AgentFileText.parse({ file: summary, extraction, truncated, generation: published.generation, text });
    });
  });
}
