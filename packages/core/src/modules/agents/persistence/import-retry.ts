import {
  forbidden,
  GetLatestImportOutput,
  IMPORT_RETRY_BATCH_SIZE,
  ImportErrorCode,
  ImportNoteOutput,
  JOB_PAYLOAD_VERSION,
  notFound,
  RequestImportRetryResponse,
  type ExecutionContextInput,
  type ImportRetryPayload,
  type RequestImportRetryInput,
} from '@physalis/contracts';
import { actors, agentSessions, docs, importJobs, importNotes, importUnresolvedLinks, items, tasks, type Database } from '@physalis/db';
import { ATTRIBUTES, NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext } from '../../../shared/domain/index.ts';
import type { RequestImportRetryResult } from '../domain/results.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  normalizeRequestImportRetryInput,
  REQUEST_IMPORT_RETRY_OPERATION,
  retryErrorCode,
  retryIdempotencyKey,
  retryRequestFor,
  type RetryNote,
} from '../domain/imports.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { createDocOutcome } from '../../docs/index.ts';
import { createTaskOutcome } from '../../tasks/index.ts';
import { resolveImportLinks } from './imports.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { IMPORT_RETRY } from '../../../queue/index.ts';
import type { JobQueueSource } from '../../../queue/index.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';

export async function requestImportRetryOutcome(
  db: Database,
  jobQueue: JobQueueSource,
  context: ExecutionContextInput,
  input: RequestImportRetryInput,
  idempotencyKey: string,
): Promise<RequestImportRetryResult> {
  const queue = await jobQueue();
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.importRetryRequest,
      operation: REQUEST_IMPORT_RETRY_OPERATION,
      normalize: () => normalizeRequestImportRetryInput(input),
      responseSchema: RequestImportRetryResponse,
      run: async (tx, ctx, request) => {
        let importId: string;
        let noteIds: string[];
        if (request.noteId !== null) {
          const [note] = await tx
            .select({ id: importNotes.id, importJobId: importNotes.importJobId, status: importNotes.status })
            .from(importNotes)
            .where(and(eq(importNotes.workspaceId, ctx.workspaceId), eq(importNotes.id, request.noteId)));
          if (note === undefined) throw new DomainFailure(notFound('import'));
          importId = note.importJobId;
          noteIds = note.status === 'failed' ? [note.id] : [];
        } else {
          const [job] = await tx
            .select({ id: importJobs.id })
            .from(importJobs)
            .where(and(eq(importJobs.workspaceId, ctx.workspaceId), eq(importJobs.id, z.uuid().parse(request.importId))));
          if (job === undefined) throw new DomainFailure(notFound('import'));
          importId = job.id;
          const failed = await tx
            .select({ id: importNotes.id })
            .from(importNotes)
            .where(and(eq(importNotes.workspaceId, ctx.workspaceId), eq(importNotes.importJobId, job.id), eq(importNotes.status, 'failed')))
            .orderBy(asc(importNotes.createdAt), asc(importNotes.id));
          noteIds = failed.map((row) => row.id);
        }
        for (let from = 0; from < noteIds.length; from += IMPORT_RETRY_BATCH_SIZE) {
          await queue.enqueueInTransaction(tx, IMPORT_RETRY, {
            version: JOB_PAYLOAD_VERSION,
            workspaceId: ctx.workspaceId,
            importId,
            actorId: ctx.actorId,
            noteIds: noteIds.slice(from, from + IMPORT_RETRY_BATCH_SIZE),
          });
        }
        return RequestImportRetryResponse.parse({ importId, queued: noteIds.length });
      },
    },
    FEATURES.imports,
  );
}

const JobSummary = z.object({
  id: z.uuid(),
  vault: z.string(),
  sessionId: z.uuid(),
  sessionName: z.string(),
  sessionEndedAt: z.date().nullable(),
  sessionExpiresAt: z.date(),
  agentId: z.uuid(),
  agentName: z.string(),
  startedAt: z.date(),
  finishedAt: z.date().nullable(),
  total: z.int(),
});

const NoteSummary = z.object({
  id: z.uuid(),
  title: z.string(),
  vaultPath: z.string(),
  kind: z.enum(['doc', 'task']),
  status: z.enum(['imported', 'failed']),
  errorCode: ImportErrorCode.catch('other').nullable(),
  attempts: z.int(),
  tags: z.array(z.string()),
  spaceId: z.uuid().nullable(),
  folderId: z.uuid().nullable(),
  listId: z.uuid().nullable(),
  targetRef: z.string().nullable(),
  docSpaceId: z.uuid().nullable(),
  docFolderId: z.uuid().nullable(),
  docListId: z.uuid().nullable(),
  taskListId: z.uuid().nullable(),
});

type Place = { readonly spaceId: string | null; readonly folderId: string | null; readonly listId: string | null };

function locationOf(place: Place): { kind: 'space' | 'folder' | 'list'; id: string } | null {
  if (place.spaceId !== null) return { kind: 'space', id: place.spaceId };
  if (place.folderId !== null) return { kind: 'folder', id: place.folderId };
  if (place.listId !== null) return { kind: 'list', id: place.listId };
  return null;
}

export function getLatestImport(db: Database, context: ExecutionContextInput, now: Date = new Date()): Promise<GetLatestImportOutput> {
  const ctx = parseContext(context);
  return withSpan(
    SPAN_NAMES.importRead,
    { workspace_id: ctx.workspaceId, session_id: ctx.sessionId ?? NO_SESSION, feature: FEATURES.imports },
    async (span) =>
      inTransaction(db, async (tx) => {
        if ((await assertActorInWorkspace(tx, ctx)) === 'agent') throw new DomainFailure(forbidden());
        const [row] = await tx
          .select({
            id: importJobs.id,
            vault: importJobs.vault,
            sessionId: importJobs.sessionId,
            sessionName: agentSessions.name,
            sessionEndedAt: agentSessions.endedAt,
            sessionExpiresAt: agentSessions.expiresAt,
            agentId: actors.id,
            agentName: actors.name,
            startedAt: importJobs.startedAt,
            finishedAt: importJobs.finishedAt,
            total: importJobs.total,
          })
          .from(importJobs)
          .innerJoin(agentSessions, and(eq(agentSessions.workspaceId, importJobs.workspaceId), eq(agentSessions.id, importJobs.sessionId)))
          .innerJoin(actors, and(eq(actors.workspaceId, importJobs.workspaceId), eq(actors.id, importJobs.agentActorId)))
          .where(eq(importJobs.workspaceId, ctx.workspaceId))
          .orderBy(desc(importJobs.startedAt), desc(importJobs.id))
          .limit(1);
        if (row === undefined) return GetLatestImportOutput.parse({ job: null });
        const job = JobSummary.parse(row);

        const noteRows = await tx
          .select({
            id: importNotes.id,
            title: importNotes.title,
            vaultPath: importNotes.vaultPath,
            kind: importNotes.kind,
            status: importNotes.status,
            errorCode: importNotes.errorCode,
            attempts: importNotes.attempts,
            tags: importNotes.tags,
            spaceId: importNotes.spaceId,
            folderId: importNotes.folderId,
            listId: importNotes.listId,
            targetRef: items.ref,
            docSpaceId: docs.spaceId,
            docFolderId: docs.folderId,
            docListId: docs.listId,
            taskListId: tasks.listId,
          })
          .from(importNotes)
          .leftJoin(items, and(eq(items.workspaceId, importNotes.workspaceId), eq(items.id, importNotes.targetItemId)))
          .leftJoin(docs, and(eq(docs.workspaceId, importNotes.workspaceId), eq(docs.itemId, importNotes.targetItemId)))
          .leftJoin(tasks, and(eq(tasks.workspaceId, importNotes.workspaceId), eq(tasks.itemId, importNotes.targetItemId)))
          .where(and(eq(importNotes.workspaceId, ctx.workspaceId), eq(importNotes.importJobId, job.id)))
          .orderBy(asc(importNotes.createdAt), asc(importNotes.id));
        const linkRows = await tx
          .select({ id: importUnresolvedLinks.id, target: importUnresolvedLinks.target, fromNoteId: importUnresolvedLinks.fromNoteId })
          .from(importUnresolvedLinks)
          .where(
            and(
              eq(importUnresolvedLinks.workspaceId, ctx.workspaceId),
              eq(importUnresolvedLinks.importJobId, job.id),
              isNull(importUnresolvedLinks.resolvedItemId),
            ),
          )
          .orderBy(asc(importUnresolvedLinks.createdAt), asc(importUnresolvedLinks.id));

        const pendingPerNote = new Map<string, number>();
        for (const link of linkRows) pendingPerNote.set(link.fromNoteId, (pendingPerNote.get(link.fromNoteId) ?? 0) + 1);
        const notes = noteRows.map((raw) => {
          const note = NoteSummary.parse(raw);
          const imported = note.targetRef !== null;
          const place: Place = !imported
            ? note
            : note.taskListId !== null
              ? { spaceId: null, folderId: null, listId: note.taskListId }
              : { spaceId: note.docSpaceId, folderId: note.docFolderId, listId: note.docListId };
          return ImportNoteOutput.parse({
            id: note.id,
            title: note.title,
            vaultPath: note.vaultPath,
            kind: note.kind,
            status: note.status,
            targetRef: note.targetRef,
            location: locationOf(place),
            tags: note.tags,
            unresolvedLinkCount: pendingPerNote.get(note.id) ?? 0,
            errorCode: note.errorCode,
            attempts: note.attempts,
          });
        });
        span.setAttribute(ATTRIBUTES.importNoteCount, notes.length);
        const ended = job.finishedAt ?? job.sessionEndedAt ?? (job.sessionExpiresAt.getTime() <= now.getTime() ? job.sessionExpiresAt : null);
        return GetLatestImportOutput.parse({
          job: {
            id: job.id,
            vault: job.vault,
            sessionId: job.sessionId,
            sessionName: job.sessionName,
            agent: { id: job.agentId, name: job.agentName },
            startedAt: job.startedAt.toISOString(),
            finishedAt: ended === null ? null : ended.toISOString(),
            total: job.total,
            notes,
            unresolvedLinks: linkRows,
          },
        });
      }),
  );
}

const RetryNoteRow = z.object({
  id: z.uuid(),
  kind: z.enum(['doc', 'task']),
  title: z.string(),
  vaultPath: z.string(),
  rawContent: z.string().nullable(),
  tags: z.array(z.string()),
  spaceId: z.uuid().nullable(),
  folderId: z.uuid().nullable(),
  listId: z.uuid().nullable(),
  errorCode: ImportErrorCode.catch('other'),
  attempts: z.int(),
});

type Created = { readonly kind: 'imported'; readonly targetItemId: string } | { readonly kind: 'failed'; readonly errorCode: ImportErrorCode };

async function createFor(
  db: Database,
  context: ExecutionContextInput,
  note: RetryNote,
  vault: string,
  key: string,
  now: Date,
): Promise<Created> {
  const request = retryRequestFor(note, vault);
  if (request.kind === 'unrecoverable') return { kind: 'failed', errorCode: request.errorCode };
  try {
    const created =
      request.kind === 'doc' ? await createDocOutcome(db, context, request.input, key) : await createTaskOutcome(db, context, request.input, key, now);
    return { kind: 'imported', targetItemId: created.response.id };
  } catch (error) {
    if (error instanceof DomainFailure) return { kind: 'failed', errorCode: retryErrorCode(error.error) };
    throw error;
  }
}

export interface ImportRetryRun {
  readonly imported: number;
  readonly failed: number;
  readonly linksResolved: number;
}

export function retryImportNotes(db: Database, payload: ImportRetryPayload, now: Date = new Date()): Promise<ImportRetryRun> {
  const ctx = { workspaceId: payload.workspaceId, actorId: payload.actorId };
  return withSpan(
    SPAN_NAMES.importRetryRun,
    { workspace_id: payload.workspaceId, session_id: NO_SESSION, feature: FEATURES.imports },
    async (span) => {
      const [job] = await db
        .select({ vault: importJobs.vault })
        .from(importJobs)
        .where(and(eq(importJobs.workspaceId, payload.workspaceId), eq(importJobs.id, payload.importId)));
      if (job === undefined) return { imported: 0, failed: 0, linksResolved: 0 };
      let imported = 0;
      let failed = 0;
      for (const noteId of payload.noteIds) {
        const [raw] = await db
          .select({
            id: importNotes.id,
            kind: importNotes.kind,
            title: importNotes.title,
            vaultPath: importNotes.vaultPath,
            rawContent: importNotes.rawContent,
            tags: importNotes.tags,
            spaceId: importNotes.spaceId,
            folderId: importNotes.folderId,
            listId: importNotes.listId,
            errorCode: importNotes.errorCode,
            attempts: importNotes.attempts,
          })
          .from(importNotes)
          .where(
            and(
              eq(importNotes.workspaceId, payload.workspaceId),
              eq(importNotes.importJobId, payload.importId),
              eq(importNotes.id, noteId),
              eq(importNotes.status, 'failed'),
            ),
          );
        if (raw === undefined) continue;
        const note = RetryNoteRow.parse(raw);
        const outcome = await createFor(db, ctx, note, job.vault, retryIdempotencyKey(note.id, note.attempts), now);
        const changed = await db
          .update(importNotes)
          .set(
            outcome.kind === 'imported'
              ? { status: 'imported', targetItemId: outcome.targetItemId, errorCode: null, rawContent: null, spaceId: null, folderId: null, listId: null, attempts: sql`${importNotes.attempts} + 1`, updatedAt: sql`now()` }
              : { errorCode: outcome.errorCode, attempts: sql`${importNotes.attempts} + 1`, updatedAt: sql`now()` },
          )
          .where(and(eq(importNotes.workspaceId, payload.workspaceId), eq(importNotes.id, note.id), eq(importNotes.status, 'failed')))
          .returning({ id: importNotes.id });
        if (changed.length > 0) {
          if (outcome.kind === 'imported') imported += 1;
          else failed += 1;
        }
      }
      const linksResolved = await inTransaction(db, (tx) => resolveImportLinks(tx, payload.workspaceId, payload.importId));
      span.setAttribute(ATTRIBUTES.importNoteCount, payload.noteIds.length);
      span.setAttribute(ATTRIBUTES.importRetriedCount, imported);
      span.setAttribute(ATTRIBUTES.importFailedCount, failed);
      span.setAttribute(ATTRIBUTES.importLinkResolvedCount, linksResolved);
      return { imported, failed, linksResolved };
    },
  );
}
