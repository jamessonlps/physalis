import {
  BeginImportResponse,
  FinishImportResponse,
  IMPORT_JOB_LINKS_MAX,
  IMPORT_TOTAL_MAX,
  notFound,
  RecordImportNoteResponse,
  validation,
  type ExecutionContext,
  type ExecutionContextInput,
  type BeginImportInput,
  type FinishImportInput,
  type RecordImportNoteInput,
} from '@physalis/contracts';
import { importJobs, importNotes, importUnresolvedLinks, items, type Database } from '@physalis/db';
import { ATTRIBUTES, SPAN_NAMES } from '@physalis/telemetry';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { BeginImportResult, FinishImportResult, RecordImportNoteResult } from '../domain/results.ts';
import { DomainFailure, SCOPE_OF_WRITE } from '../../../shared/domain/index.ts';
import { wikilinkKey } from '../../brain/index.ts';
import {
  BEGIN_IMPORT_OPERATION,
  FINISH_IMPORT_OPERATION,
  linkTargetDoc,
  normalizeBeginImportInput,
  normalizeFinishImportInput,
  planImportNote,
  RECORD_IMPORT_NOTE_OPERATION,
  refKind,
  type NotePlan,
} from '../domain/imports.ts';
import { locateDocLocation } from '../../docs/index.ts';
import { agentDestinationAllows, assertAgentDestination, itemLocatorCondition, type AgentDestinationScope } from '../../../shared/persistence/index.ts';
import { executeIdempotentWrite, NO_EXISTING_TARGET, prepareNothing } from '../../../shared/persistence/index.ts';
import { chainOfItem } from '../../../shared/persistence/index.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

const JobRow = z.object({
  id: z.uuid(),
  vault: z.string(),
  sessionId: z.uuid(),
  finishedAt: z.date().nullable(),
});
type JobRow = z.infer<typeof JobRow>;

async function lockJob(tx: Transaction, ctx: ExecutionContext, importId: string): Promise<JobRow> {
  const [row] = await tx
    .select({ id: importJobs.id, vault: importJobs.vault, sessionId: importJobs.sessionId, finishedAt: importJobs.finishedAt })
    .from(importJobs)
    .where(and(eq(importJobs.workspaceId, ctx.workspaceId), eq(importJobs.id, importId), eq(importJobs.agentActorId, ctx.actorId)))
    .for('update', { of: importJobs });
  if (row === undefined) throw new DomainFailure(notFound('import'));
  return JobRow.parse(row);
}

function isClosed(job: JobRow, periodId: string): boolean {
  return job.finishedAt !== null || job.sessionId !== periodId;
}

export function beginImportOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: BeginImportInput,
  idempotencyKey: string,
  now: Date = new Date(),
): Promise<BeginImportResult> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'agent',
    scopes: SCOPE_OF_WRITE.begin_import,
    tokenTargets: NO_EXISTING_TARGET,
    now,
    span: SPAN_NAMES.importBegin,
    feature: FEATURES.imports,
    operation: BEGIN_IMPORT_OPERATION,
    normalize: () => normalizeBeginImportInput(input),
    hash: (request) => request,
    storedSchema: BeginImportResponse,
    prepare: prepareNothing,
    run: async ({ tx, ctx, request, gate }) => {
      await gate.authorize();
      const [job] = await tx
        .insert(importJobs)
        .values({ workspaceId: ctx.workspaceId, sessionId: gate.lock.period.id, agentActorId: ctx.actorId, vault: request.vault, total: request.total })
        .returning({ id: importJobs.id });
      const response = BeginImportResponse.parse({ importId: job?.id });
      return { stored: response, fresh: response };
    },
  });
}

async function assertRoomForNote(tx: Transaction, ctx: ExecutionContext, jobId: string): Promise<void> {
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(importNotes)
    .where(and(eq(importNotes.workspaceId, ctx.workspaceId), eq(importNotes.importJobId, jobId)));
  if (z.int().parse(row?.count) >= IMPORT_TOTAL_MAX) throw new DomainFailure(validation([{ path: ['importId'], code: 'import_full' }]));
}

const NoteRow = z.object({ id: z.uuid(), status: z.enum(['imported', 'failed']) });

async function noteLinkCount(tx: Transaction, ctx: ExecutionContext, noteId: string): Promise<number> {
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(importUnresolvedLinks)
    .where(and(eq(importUnresolvedLinks.workspaceId, ctx.workspaceId), eq(importUnresolvedLinks.fromNoteId, noteId)));
  return z.int().parse(row?.count);
}

const ItemRow = z.object({
  id: z.uuid(),
  type: z.string(),
  source: z.string().nullable(),
  sourceAccount: z.string().nullable(),
  sourceExternalId: z.string().nullable(),
});

async function importedItem(tx: Transaction, ctx: ExecutionContext, scope: AgentDestinationScope, job: JobRow, plan: Extract<NotePlan, { status: 'imported' }>): Promise<string> {
  const resource = refKind(plan.ref) ?? plan.kind;
  const [row] = await tx
    .select({ id: items.id, type: items.type, source: items.source, sourceAccount: items.sourceAccount, sourceExternalId: items.sourceExternalId })
    .from(items)
    .where(
      and(eq(items.workspaceId, ctx.workspaceId), itemLocatorCondition(plan.ref), inArray(items.type, ['task', 'doc']), isNull(items.deletedAt), isNull(items.archivedAt)),
    );
  if (row === undefined) throw new DomainFailure(notFound(resource));
  const item = ItemRow.parse(row);
  const type = item.type === 'doc' ? 'doc' : 'task';
  if (!(await agentDestinationAllows(tx, scope, [await chainOfItem(tx, ctx, { id: item.id, type })]))) throw new DomainFailure(notFound(resource));
  if (type !== plan.kind) throw new DomainFailure(validation([{ path: ['ref'], code: 'kind_mismatch' }]));
  if (item.source !== 'obsidian' || item.sourceAccount !== job.vault || item.sourceExternalId !== plan.path) {
    throw new DomainFailure(validation([{ path: ['ref'], code: 'source_mismatch' }]));
  }
  return item.id;
}

function locationColumns(location: Extract<NotePlan, { status: 'failed' }>['location']) {
  return {
    spaceId: location?.kind === 'space' ? location.id : null,
    folderId: location?.kind === 'folder' ? location.id : null,
    listId: location?.kind === 'list' ? location.id : null,
  };
}

async function replaceNoteLinks(tx: Transaction, ctx: ExecutionContext, jobId: string, noteId: string, targets: readonly string[]): Promise<number> {
  await tx
    .delete(importUnresolvedLinks)
    .where(and(eq(importUnresolvedLinks.workspaceId, ctx.workspaceId), eq(importUnresolvedLinks.fromNoteId, noteId)));
  const [others] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(importUnresolvedLinks)
    .where(and(eq(importUnresolvedLinks.workspaceId, ctx.workspaceId), eq(importUnresolvedLinks.importJobId, jobId)));
  const kept = targets.slice(0, Math.max(0, IMPORT_JOB_LINKS_MAX - z.int().parse(others?.count)));
  if (kept.length > 0) {
    await tx
      .insert(importUnresolvedLinks)
      .values(kept.map((target) => ({ workspaceId: ctx.workspaceId, importJobId: jobId, fromNoteId: noteId, target })));
  }
  return kept.length;
}

export function recordImportNoteOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: RecordImportNoteInput,
  idempotencyKey: string,
  now: Date = new Date(),
): Promise<RecordImportNoteResult> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'agent',
    scopes: SCOPE_OF_WRITE.record_import_note,
    tokenTargets: NO_EXISTING_TARGET,
    now,
    span: SPAN_NAMES.importRecordNote,
    feature: FEATURES.imports,
    operation: RECORD_IMPORT_NOTE_OPERATION,
    normalize: () => planImportNote(input),
    hash: (plan) => plan,
    storedSchema: RecordImportNoteResponse,
    prepare: prepareNothing,
    run: async ({ tx, ctx, request: plan, span, gate }) => {
      await gate.authorize();
      const auth = gate.lock;
      const job = await lockJob(tx, ctx, plan.importId);
      if (isClosed(job, auth.period.id)) throw new DomainFailure(validation([{ path: ['importId'], code: 'import_finished' }]));

      const [found] = await tx
        .select({ id: importNotes.id, status: importNotes.status })
        .from(importNotes)
        .where(and(eq(importNotes.workspaceId, ctx.workspaceId), eq(importNotes.importJobId, job.id), eq(importNotes.vaultPath, plan.path)))
        .for('update');
      const existing = found === undefined ? undefined : NoteRow.parse(found);
      if (existing?.status === 'imported') {
        span.setAttribute(ATTRIBUTES.importOutcome, 'replayed');
        return { replay: RecordImportNoteResponse.parse({ noteId: existing.id, status: 'imported', unresolvedKept: await noteLinkCount(tx, ctx, existing.id) }) };
      }

      if (existing === undefined) await assertRoomForNote(tx, ctx, job.id);

      const columns =
        plan.status === 'imported'
          ? {
              status: plan.status,
              targetItemId: await importedItem(tx, ctx, auth, job, plan),
              errorCode: null,
              rawContent: null,
              ...locationColumns(null),
            }
          : {
              status: plan.status,
              targetItemId: null,
              errorCode: plan.errorCode,
              rawContent: plan.rawContent,
              ...(await failedLocation(tx, ctx, auth, plan)),
            };
      const values = { title: plan.title, kind: plan.kind, tags: [...plan.tags], ...columns };
      let noteId: string;
      if (existing === undefined) {
        const [inserted] = await tx
          .insert(importNotes)
          .values({ workspaceId: ctx.workspaceId, importJobId: job.id, vaultPath: plan.path, ...values })
          .returning({ id: importNotes.id });
        noteId = z.uuid().parse(inserted?.id);
      } else {
        noteId = existing.id;
        await tx
          .update(importNotes)
          .set({ ...values, updatedAt: sql`now()` })
          .where(and(eq(importNotes.workspaceId, ctx.workspaceId), eq(importNotes.id, noteId)));
      }
      const unresolvedKept = await replaceNoteLinks(tx, ctx, job.id, noteId, plan.links);
      span.setAttribute(ATTRIBUTES.importOutcome, plan.status);
      const response = RecordImportNoteResponse.parse({ noteId, status: plan.status, unresolvedKept });
      return { stored: response, fresh: response };
    },
  });
}

async function failedLocation(tx: Transaction, ctx: ExecutionContext, scope: AgentDestinationScope, plan: Extract<NotePlan, { status: 'failed' }>) {
  if (plan.location !== null) {
    await assertAgentDestination(tx, scope, [await locateDocLocation(tx, ctx.workspaceId, plan.location)]);
  }
  return locationColumns(plan.location);
}

const CountRow = z.object({ count: z.int() });

export async function importCounts(tx: Transaction, workspaceId: string, jobId: string) {
  const notes = await tx
    .select({ status: importNotes.status, count: sql<number>`count(*)::int` })
    .from(importNotes)
    .where(and(eq(importNotes.workspaceId, workspaceId), eq(importNotes.importJobId, jobId)))
    .groupBy(importNotes.status);
  const [links] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(importUnresolvedLinks)
    .where(
      and(
        eq(importUnresolvedLinks.workspaceId, workspaceId),
        eq(importUnresolvedLinks.importJobId, jobId),
        isNull(importUnresolvedLinks.resolvedItemId),
      ),
    );
  const countOf = (status: 'imported' | 'failed') => notes.find((row) => row.status === status)?.count ?? 0;
  return { imported: countOf('imported'), failed: countOf('failed'), unresolvedLinks: CountRow.parse(links).count };
}

export async function resolveImportLinks(tx: Transaction, workspaceId: string, jobId: string): Promise<number> {
  const pending = await tx
    .select({ id: importUnresolvedLinks.id, target: importUnresolvedLinks.target })
    .from(importUnresolvedLinks)
    .where(
      and(
        eq(importUnresolvedLinks.workspaceId, workspaceId),
        eq(importUnresolvedLinks.importJobId, jobId),
        isNull(importUnresolvedLinks.resolvedItemId),
      ),
    );
  if (pending.length === 0) return 0;
  const keys = [...new Set(pending.map((link) => wikilinkKey(link.target)))].filter((key) => key !== '');
  if (keys.length === 0) return 0;
  const docs = await tx
    .select({ id: items.id, title: items.title })
    .from(items)
    .where(and(eq(items.workspaceId, workspaceId), eq(items.type, 'doc'), isNull(items.deletedAt), inArray(sql<string>`lower(${items.title})`, keys)));
  const byDoc = new Map<string, string[]>();
  for (const link of pending) {
    const docId = linkTargetDoc(link.target, docs);
    if (docId !== null) byDoc.set(docId, [...(byDoc.get(docId) ?? []), link.id]);
  }
  for (const [docId, linkIds] of byDoc) {
    await tx
      .update(importUnresolvedLinks)
      .set({ resolvedItemId: docId, resolvedAt: sql`now()` })
      .where(and(eq(importUnresolvedLinks.workspaceId, workspaceId), inArray(importUnresolvedLinks.id, linkIds), isNull(importUnresolvedLinks.resolvedItemId)));
  }
  return [...byDoc.values()].reduce((sum, linkIds) => sum + linkIds.length, 0);
}

export function finishImportOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: FinishImportInput,
  idempotencyKey: string,
  now: Date = new Date(),
): Promise<FinishImportResult> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'agent',
    scopes: SCOPE_OF_WRITE.finish_import,
    tokenTargets: NO_EXISTING_TARGET,
    now,
    span: SPAN_NAMES.importFinish,
    feature: FEATURES.imports,
    operation: FINISH_IMPORT_OPERATION,
    normalize: () => normalizeFinishImportInput(input),
    hash: (request) => request,
    storedSchema: FinishImportResponse,
    prepare: prepareNothing,
    run: async ({ tx, ctx, request, span, gate }) => {
      await gate.authorize();
      const job = await lockJob(tx, ctx, request.importId);
      if (job.finishedAt === null) {
        await tx
          .update(importJobs)
          .set({ finishedAt: sql`now()` })
          .where(and(eq(importJobs.workspaceId, ctx.workspaceId), eq(importJobs.id, job.id)));
      }
      const resolved = await resolveImportLinks(tx, ctx.workspaceId, job.id);
      const counts = await importCounts(tx, ctx.workspaceId, job.id);
      const [closed] = await tx
        .select({ finishedAt: importJobs.finishedAt })
        .from(importJobs)
        .where(and(eq(importJobs.workspaceId, ctx.workspaceId), eq(importJobs.id, job.id)));
      span.setAttribute(ATTRIBUTES.importNoteCount, counts.imported + counts.failed);
      span.setAttribute(ATTRIBUTES.importFailedCount, counts.failed);
      span.setAttribute(ATTRIBUTES.importLinkResolvedCount, resolved);
      const response = FinishImportResponse.parse({ importId: job.id, ...counts, finishedAt: closed?.finishedAt?.toISOString() });
      return { stored: response, fresh: response };
    },
  });
}
