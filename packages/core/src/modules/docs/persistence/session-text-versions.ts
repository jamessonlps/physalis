import { DocBlockDigest, DocOperationId, DocVersionId, type AgentSessionId } from '@physalis/contracts';
import { docOperations, docVersions } from '@physalis/db';
import { and, asc, desc, eq, inArray, lt, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { CollabDocKey, SessionTextOperation, SessionTextVersion } from '../domain/collab.ts';
import type { SessionRevertOperation, SessionRevertPlan } from '../domain/session-revert.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

export interface SessionTextQuery extends CollabDocKey {
  readonly sessionId: AgentSessionId;
  readonly createdBefore: DocOperationId | null;
}

const OperationRow = z.object({
  operationId: DocOperationId,
  applied: z.boolean(),
  failed: z.boolean(),
  versionId: DocVersionId.nullable(),
  seq: z.int().min(1).nullable(),
  digest: z.array(DocBlockDigest).nullable(),
  contentHash: z.string().nullable(),
  schemaVersion: z.int().min(1).nullable(),
});
const VersionRow = z.object({ versionId: DocVersionId, digest: z.array(DocBlockDigest), contentHash: z.string(), schemaVersion: z.int().min(1) });

async function versionBelow(tx: Transaction, doc: CollabDocKey, seq: number): Promise<SessionTextVersion | null> {
  const [row] = await tx
    .select({ versionId: docVersions.id, digest: docVersions.blockDigest, contentHash: docVersions.contentHash, schemaVersion: docVersions.schemaVersion })
    .from(docVersions)
    .where(and(eq(docVersions.workspaceId, doc.workspaceId), eq(docVersions.docItemId, doc.docItemId), lt(docVersions.seq, seq)))
    .orderBy(desc(docVersions.seq))
    .limit(1);
  return row === undefined ? null : VersionRow.parse(row);
}

export interface OperationTextQuery extends CollabDocKey {
  readonly operationId: DocOperationId;
}

export async function readSessionTextOperations(tx: Transaction, query: SessionTextQuery): Promise<SessionTextOperation[]> {
  const bound =
    query.createdBefore === null
      ? undefined
      : sql`(${docOperations.createdAt}, ${docOperations.id}) < (select bound.created_at, bound.id from doc_operations bound where bound.workspace_id = ${query.workspaceId} and bound.id = ${query.createdBefore})`;
  return readTextOperations(tx, query, and(eq(docOperations.sessionId, query.sessionId), bound));
}

export async function readOperationTextOperations(tx: Transaction, query: OperationTextQuery): Promise<SessionTextOperation[]> {
  return readTextOperations(tx, query, eq(docOperations.id, query.operationId));
}

async function readTextOperations(tx: Transaction, doc: CollabDocKey, selector: SQL | undefined): Promise<SessionTextOperation[]> {
  const rows = await tx
    .select({
      operationId: docOperations.id,
      applied: sql<boolean>`${docOperations.appliedAt} is not null`,
      failed: sql<boolean>`${docOperations.errorCode} is not null`,
      versionId: docVersions.id,
      seq: docVersions.seq,
      digest: docVersions.blockDigest,
      contentHash: docVersions.contentHash,
      schemaVersion: docVersions.schemaVersion,
    })
    .from(docOperations)
    .leftJoin(docVersions, and(eq(docVersions.workspaceId, docOperations.workspaceId), eq(docVersions.operationId, docOperations.id)))
    .where(
      and(
        eq(docOperations.workspaceId, doc.workspaceId),
        eq(docOperations.docItemId, doc.docItemId),
        inArray(docOperations.kind, ['append', 'edit']),
        selector,
      ),
    )
    .orderBy(asc(docOperations.createdAt), asc(docOperations.id));
  const operations: SessionTextOperation[] = [];
  for (const raw of rows) {
    const row = OperationRow.parse(raw);
    const { operationId } = row;
    if (!row.applied && !row.failed) {
      operations.push({ kind: 'pending', operationId });
      continue;
    }
    if (row.versionId === null || row.seq === null || row.digest === null || row.contentHash === null || row.schemaVersion === null) {
      operations.push({ kind: 'skipped', operationId });
      continue;
    }
    const after = { versionId: row.versionId, digest: row.digest, contentHash: row.contentHash, schemaVersion: row.schemaVersion };
    operations.push({ kind: 'versioned', operationId, before: await versionBelow(tx, doc, row.seq), after });
  }
  return operations;
}

export type DigestRevertOperation =
  | (Extract<SessionRevertOperation, { readonly kind: 'versioned' }> & { readonly source: SessionTextVersion })
  | Exclude<SessionRevertOperation, { readonly kind: 'versioned' }>;

export function revertOperationsOf(operations: readonly SessionTextOperation[]): DigestRevertOperation[] {
  return operations.map((operation) => {
    if (operation.kind !== 'versioned') return operation;
    const before = operation.before;
    if (before === null) return { kind: 'skipped', operationId: operation.operationId };
    const fingerprints = (version: SessionTextVersion) => version.digest.map((block) => block.fingerprint);
    return { kind: 'versioned', operationId: operation.operationId, before: fingerprints(before), after: fingerprints(operation.after), source: before };
  });
}

async function lastVersionDigest(tx: Transaction, doc: CollabDocKey): Promise<DocBlockDigest[] | null> {
  const [row] = await tx
    .select({ digest: docVersions.blockDigest })
    .from(docVersions)
    .where(and(eq(docVersions.workspaceId, doc.workspaceId), eq(docVersions.docItemId, doc.docItemId)))
    .orderBy(desc(docVersions.seq))
    .limit(1);
  return row === undefined ? null : z.array(DocBlockDigest).parse(row.digest);
}

export async function readSessionRevertInput(
  tx: Transaction,
  query: SessionTextQuery,
): Promise<{ readonly working: readonly DocBlockDigest[]; readonly operations: readonly DigestRevertOperation[] }> {
  return revertInputOf(tx, query, await readSessionTextOperations(tx, query));
}

export async function readOperationRevertInput(
  tx: Transaction,
  query: OperationTextQuery,
): Promise<{ readonly working: readonly DocBlockDigest[]; readonly operations: readonly DigestRevertOperation[] }> {
  return revertInputOf(tx, query, await readOperationTextOperations(tx, query));
}

async function revertInputOf(
  tx: Transaction,
  doc: CollabDocKey,
  read: readonly SessionTextOperation[],
): Promise<{ readonly working: readonly DocBlockDigest[]; readonly operations: readonly DigestRevertOperation[] }> {
  return { working: (await lastVersionDigest(tx, doc)) ?? [], operations: revertOperationsOf(read) };
}

export function revertedMarkdown(working: readonly DocBlockDigest[], plan: SessionRevertPlan<Extract<DigestRevertOperation, { readonly kind: 'versioned' }>>): string {
  const blocks = working.map((block) => block.markdown);
  for (const step of plan.steps) {
    for (const hunk of [...step.hunks].reverse()) {
      blocks.splice(hunk.oldStart, hunk.oldCount, ...step.operation.source.digest.slice(hunk.newStart, hunk.newStart + hunk.newCount).map((block) => block.markdown));
    }
  }
  return blocks.join('\n\n');
}
