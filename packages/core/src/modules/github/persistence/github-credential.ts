import {
  GithubCredentialWrite,
  GithubSettingsOutput,
  REMOVE_GITHUB_CREDENTIAL_OPERATION,
  SET_GITHUB_CREDENTIAL_OPERATION,
  type ExecutionContextInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, githubCredentials, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext, SecretsUnavailableError, type SecretsKey } from '../../../shared/domain/index.ts';
import { assertActorInWorkspace, FEATURES, inTransaction, personWrite, spanAttributes, type Transaction } from '../../../shared/persistence/index.ts';
import type { JobQueueSource } from '../../../queue/index.ts';
import { credentialInfoOf, normalizeGithubToken } from '../domain/pull-requests.ts';
import type { GithubCredentialWriteResult } from '../domain/results.ts';
import { enqueueGithubSync, resolveGithubQueue } from './github-queue.ts';

export function githubBinding(workspaceId: string) {
  return { workspaceId, provider: 'github', purpose: 'github-credential' } as const;
}

function requireSecretsKey(secretsKey: SecretsKey | undefined): SecretsKey {
  if (secretsKey === undefined) throw new SecretsUnavailableError();
  return secretsKey;
}

const StoredState = z.enum(['pending', 'ok', 'rejected']);
const Returned = z.object({ setAt: z.date() });

export const CredentialRow = z.object({
  ciphertext: z.instanceof(Buffer),
  nonce: z.instanceof(Buffer),
  tag: z.instanceof(Buffer),
  keyFingerprint: z.string(),
  scheme: z.int(),
  state: StoredState,
  login: z.string().nullable(),
  checkedAt: z.date().nullable(),
  setAt: z.date(),
});
export type CredentialRow = z.infer<typeof CredentialRow>;

export async function readCredentialRow(tx: Transaction, workspaceId: WorkspaceId, lock?: 'update'): Promise<CredentialRow | undefined> {
  const query = tx
    .select({
      ciphertext: githubCredentials.ciphertext,
      nonce: githubCredentials.nonce,
      tag: githubCredentials.tag,
      keyFingerprint: githubCredentials.keyFingerprint,
      scheme: githubCredentials.scheme,
      state: githubCredentials.state,
      login: githubCredentials.login,
      checkedAt: githubCredentials.checkedAt,
      setAt: githubCredentials.setAt,
    })
    .from(githubCredentials)
    .where(eq(githubCredentials.workspaceId, workspaceId));
  const [row] = lock === undefined ? await query : await query.for(lock);
  return row === undefined ? undefined : CredentialRow.parse(row);
}

export function openToken(secretsKey: SecretsKey | undefined, workspaceId: string, row: CredentialRow): string | null {
  if (secretsKey === undefined) return null;
  const opened = secretsKey.open(githubBinding(workspaceId), row);
  return opened.state === 'ok' ? opened.secret.reveal() : null;
}

export async function setGithubCredentialOutcome(
  db: Database,
  secretsKey: SecretsKey | undefined,
  jobQueue: JobQueueSource,
  context: ExecutionContextInput,
  input: unknown,
  idempotencyKey: string,
): Promise<GithubCredentialWriteResult> {
  let token = '';
  const queue = await resolveGithubQueue(jobQueue);
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.githubCredentialSet,
      operation: SET_GITHUB_CREDENTIAL_OPERATION,
      normalize: () => {
        token = normalizeGithubToken(input);
        return { tokenDigest: requireSecretsKey(secretsKey).digest(token) };
      },
      responseSchema: GithubCredentialWrite,
      run: async (tx, ctx, _request, traceId) => {
        const existing = await readCredentialRow(tx, ctx.workspaceId, 'update');
        const sealed = requireSecretsKey(secretsKey).seal(githubBinding(ctx.workspaceId), token);
        const values = { ...sealed, state: 'pending', login: null, checkedAt: null, setAt: new Date(), setByActorId: ctx.actorId };
        const rows = await tx
          .insert(githubCredentials)
          .values({ workspaceId: ctx.workspaceId, ...values })
          .onConflictDoUpdate({ target: githubCredentials.workspaceId, set: values })
          .returning({ setAt: githubCredentials.setAt });
        await tx.insert(activity).values({
          workspaceId: ctx.workspaceId,
          actorId: ctx.actorId,
          operation: SET_GITHUB_CREDENTIAL_OPERATION,
          itemId: null,
          before: { source: existing === undefined ? null : 'workspace' },
          after: { source: 'workspace' },
          revision: null,
          traceId,
          sessionId: null,
        });
        await enqueueGithubSync(tx, queue, ctx.workspaceId);
        return GithubCredentialWrite.parse({ setAt: Returned.parse(rows[0]).setAt.toISOString() });
      },
    },
    FEATURES.github,
  );
}

export async function removeGithubCredentialOutcome(db: Database, jobQueue: JobQueueSource, context: ExecutionContextInput, idempotencyKey: string): Promise<GithubCredentialWriteResult> {
  const queue = await resolveGithubQueue(jobQueue);
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.githubCredentialRemove,
      operation: REMOVE_GITHUB_CREDENTIAL_OPERATION,
      normalize: () => ({}),
      responseSchema: GithubCredentialWrite,
      run: async (tx, ctx, _request, traceId) => {
        const removed = await tx.delete(githubCredentials).where(eq(githubCredentials.workspaceId, ctx.workspaceId)).returning({ setAt: githubCredentials.setAt });
        if (removed.length > 0) {
          await tx.insert(activity).values({
            workspaceId: ctx.workspaceId,
            actorId: ctx.actorId,
            operation: REMOVE_GITHUB_CREDENTIAL_OPERATION,
            itemId: null,
            before: { source: 'workspace' },
            after: { source: null },
            revision: null,
            traceId,
            sessionId: null,
          });
          await enqueueGithubSync(tx, queue, ctx.workspaceId);
        }
        return GithubCredentialWrite.parse({ setAt: null });
      },
    },
    FEATURES.github,
  );
}

export async function readGithubSettings(db: Database, secretsKey: SecretsKey | undefined, context: ExecutionContextInput): Promise<GithubSettingsOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.githubSettingsRead, spanAttributes(ctx, FEATURES.github), () =>
    inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const row = await readCredentialRow(tx, ctx.workspaceId);
      const readable = row !== undefined && openToken(secretsKey, ctx.workspaceId, row) !== null;
      return GithubSettingsOutput.parse({
        secretsKey: secretsKey === undefined ? 'missing' : 'configured',
        credential: credentialInfoOf(row, readable),
      });
    }),
  );
}
