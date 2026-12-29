import { ActorId, DocBlockDigest, DocOperationId, DocVersionId, DocVersionVia, type WorkspaceId } from '@physalis/contracts';
import { actors, docVersionAuthors, docVersions } from '@physalis/db';
import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { CollabDocKey, CollabStoreInput, CollabVersionContent } from '../domain/collab.ts';
import { docContentHash, versionSummary } from '../domain/block-diff.ts';
import { decideVersionWrite, operationVia, type LastVersion, type VersionOperation } from '../domain/doc-versions.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

const VersionContent = z
  .object({ projectionMd: z.string(), blocks: z.array(z.unknown()), digest: z.array(DocBlockDigest) })
  .refine((content) => content.blocks.length === content.digest.length, { error: 'The digest must have one entry per block.' });

const CaptureInput = z
  .object({
    projectionMd: z.string(),
    blocks: z.array(z.unknown()),
    digest: z.array(DocBlockDigest),
    serializerVersion: z.int().min(1),
    schemaVersion: z.int().min(1),
    authors: z.array(ActorId),
    appliedOperationIds: z.array(DocOperationId),
    operationContents: z.array(z.object({ operationId: DocOperationId, before: VersionContent, authorsBefore: z.array(ActorId), after: VersionContent })),
  })
  .refine((input) => input.blocks.length === input.digest.length, { error: 'The digest must have one entry per block.' })
  .refine(
    (input) =>
      input.operationContents.length === input.appliedOperationIds.length &&
      input.operationContents.every((content, index) => content.operationId === input.appliedOperationIds[index]),
    { error: 'Each applied operation must carry its content, in the same order.' },
  );
export type CaptureInput = z.infer<typeof CaptureInput>;

export function parseCaptureInput(input: CollabStoreInput): CaptureInput {
  return CaptureInput.parse({
    projectionMd: input.projectionMd,
    blocks: input.blocks,
    digest: input.digest,
    serializerVersion: input.serializerVersion,
    schemaVersion: input.schemaVersion,
    authors: input.authors,
    appliedOperationIds: input.appliedOperationIds,
    operationContents: input.operationContents,
  });
}

export const AppliedOperationRow = z.object({ id: DocOperationId, kind: z.enum(['append', 'edit', 'restore', 'undo']), actorId: ActorId, sessionId: z.uuid().nullable(), payload: z.unknown() });
export type AppliedOperationRow = z.infer<typeof AppliedOperationRow>;

const LastRow = z.object({ id: z.uuid(), seq: z.int().min(1), via: DocVersionVia, createdAt: z.date(), contentHash: z.string() });
const DigestRow = z.object({ blockDigest: z.array(DocBlockDigest) });
const NowRow = z.object({ now: z.string() });
const SystemKeyRow = z.object({ id: ActorId, systemKey: z.string().nullable() });
const RestoredFrom = z.object({ versionId: z.uuid() });
const InsertedRow = z.object({ id: DocVersionId, createdAt: z.date() });

const fingerprintsOf = (digest: readonly DocBlockDigest[]): string[] => digest.map((block) => block.fingerprint);

function ofDoc(doc: CollabDocKey) {
  return and(eq(docVersions.workspaceId, doc.workspaceId), eq(docVersions.docItemId, doc.docItemId));
}

export async function readLastVersion(tx: Transaction, doc: CollabDocKey): Promise<LastVersion | null> {
  const [row] = await tx
    .select({ id: docVersions.id, seq: docVersions.seq, via: docVersions.via, createdAt: docVersions.createdAt, contentHash: docVersions.contentHash })
    .from(docVersions)
    .where(ofDoc(doc))
    .orderBy(desc(docVersions.seq))
    .limit(1);
  return row === undefined ? null : LastRow.parse(row);
}

async function fingerprintsBelow(tx: Transaction, doc: CollabDocKey, beforeSeq: number): Promise<string[]> {
  const [row] = await tx
    .select({ blockDigest: docVersions.blockDigest })
    .from(docVersions)
    .where(and(ofDoc(doc), lt(docVersions.seq, beforeSeq)))
    .orderBy(desc(docVersions.seq))
    .limit(1);
  return row === undefined ? [] : fingerprintsOf(DigestRow.parse(row).blockDigest);
}

async function fingerprintsOfVersion(tx: Transaction, versionId: string): Promise<string[]> {
  const [row] = await tx.select({ blockDigest: docVersions.blockDigest }).from(docVersions).where(eq(docVersions.id, versionId));
  return fingerprintsOf(DigestRow.parse(row).blockDigest);
}

export async function databaseNow(tx: Transaction): Promise<Date> {
  const clock = await tx.execute(sql`select to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as now`);
  return new Date(NowRow.parse(clock.rows[0]).now);
}

interface Capture {
  readonly tx: Transaction;
  readonly doc: CollabDocKey;
  readonly revision: number;
  readonly schemaVersion: number;
  readonly serializerVersion: number;
  readonly now: Date;
  last: LastVersion | null;
  lastFingerprints: string[] | null;
}

async function lastFingerprints(capture: Capture): Promise<string[]> {
  if (capture.lastFingerprints !== null) return capture.lastFingerprints;
  const found = capture.last === null ? [] : await fingerprintsOfVersion(capture.tx, capture.last.id);
  capture.lastFingerprints = found;
  return found;
}

async function addAuthors(tx: Transaction, workspaceId: WorkspaceId, versionId: string, authors: readonly string[]): Promise<void> {
  if (authors.length === 0) return;
  await tx
    .insert(docVersionAuthors)
    .values([...new Set(authors)].map((actorId) => ({ workspaceId, versionId, actorId })))
    .onConflictDoNothing();
}

async function captureStep(
  capture: Capture,
  content: CollabVersionContent,
  authors: readonly string[],
  operation: (VersionOperation & { readonly restoredFromVersionId: string | null }) | null,
): Promise<void> {
  const fingerprints = fingerprintsOf(content.digest);
  const contentHash = docContentHash(fingerprints);
  const decision = decideVersionWrite({ last: capture.last, operation, authors, contentHash, now: capture.now });
  if (decision.kind === 'none') return;
  const { tx, doc } = capture;
  const columns = {
    projectionMd: content.projectionMd,
    blocksJson: content.blocks,
    blockDigest: content.digest,
    contentHash,
    schemaVersion: capture.schemaVersion,
    serializerVersion: capture.serializerVersion,
    itemRevision: capture.revision,
  };
  if (decision.kind === 'absorb') {
    const last = decision.version;
    const summary = versionSummary(await fingerprintsBelow(tx, doc, last.seq), fingerprints);
    await tx.update(docVersions).set({ ...columns, summary, updatedAt: sql`now()` }).where(eq(docVersions.id, last.id));
    await addAuthors(tx, doc.workspaceId, last.id, authors);
    capture.last = { ...last, contentHash };
    capture.lastFingerprints = fingerprints;
    return;
  }
  const summary = versionSummary(await lastFingerprints(capture), fingerprints);
  const restoredFromVersionId = operation?.restoredFromVersionId ?? null;
  if (restoredFromVersionId !== null) {
    const [source] = await tx.select({ id: docVersions.id }).from(docVersions).where(and(ofDoc(doc), eq(docVersions.id, restoredFromVersionId)));
    if (source === undefined) throw new Error('restored version is not of this doc');
  }
  const [row] = await tx
    .insert(docVersions)
    .values({
      ...columns,
      workspaceId: doc.workspaceId,
      docItemId: doc.docItemId,
      seq: (capture.last?.seq ?? 0) + 1,
      via: decision.via,
      operationId: operation?.operationId ?? null,
      restoredFromVersionId,
      summary,
    })
    .returning({ id: docVersions.id, createdAt: docVersions.createdAt });
  const inserted = InsertedRow.parse(row);
  await addAuthors(tx, doc.workspaceId, inserted.id, operation === null ? authors : [operation.actorId]);
  capture.last = { id: inserted.id, seq: (capture.last?.seq ?? 0) + 1, via: decision.via, createdAt: inserted.createdAt, contentHash };
  capture.lastFingerprints = fingerprints;
}

export async function captureVersions(
  tx: Transaction,
  doc: CollabDocKey,
  input: CaptureInput,
  revision: number,
  applied: readonly AppliedOperationRow[],
): Promise<void> {
  const capture: Capture = {
    tx,
    doc,
    revision,
    schemaVersion: input.schemaVersion,
    serializerVersion: input.serializerVersion,
    now: await databaseNow(tx),
    last: await readLastVersion(tx, doc),
    lastFingerprints: null,
  };
  const byId = new Map(applied.map((row) => [row.id, row]));
  const systemKeys = new Map<string, string | null>();
  if (applied.length > 0) {
    const rows = await tx
      .select({ id: actors.id, systemKey: actors.systemKey })
      .from(actors)
      .where(and(eq(actors.workspaceId, doc.workspaceId), inArray(actors.id, [...new Set(applied.map((row) => row.actorId))])));
    for (const row of rows) {
      const parsed = SystemKeyRow.parse(row);
      systemKeys.set(parsed.id, parsed.systemKey);
    }
  }
  for (const content of input.operationContents) {
    const operation = byId.get(content.operationId);
    if (operation === undefined) continue;
    await captureStep(capture, content.before, content.authorsBefore, null);
    const via = operationVia({ kind: operation.kind, sessionId: operation.sessionId, actorSystemKey: systemKeys.get(operation.actorId) ?? null });
    const restoredFromVersionId = via === 'restore' ? RestoredFrom.parse(operation.payload).versionId : null;
    await captureStep(capture, content.after, [], { via, operationId: operation.id, actorId: operation.actorId, restoredFromVersionId });
  }
  await captureStep(capture, { projectionMd: input.projectionMd, blocks: input.blocks, digest: input.digest }, input.authors, null);
}
