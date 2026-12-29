import {
  ListAiPoliciesOutput,
  notFound,
  SET_SPACE_AI_POLICY_OPERATION,
  SpaceAiPolicy,
  type ExecutionContextInput,
  type SetSpaceAiPolicyInput,
} from '@physalis/contracts';
import { activity, spaces, type Database } from '@physalis/db';
import { ATTRIBUTES, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { normalizeSpaceAiPolicy } from '../domain/ai-budget.ts';
import { parseContext } from '../../../shared/domain/index.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';

export function setSpaceAiPolicyOutcome(
  db: Database,
  context: ExecutionContextInput,
  spaceId: string,
  input: SetSpaceAiPolicyInput,
  idempotencyKey: string,
): Promise<{ response: SpaceAiPolicy; replayed: boolean }> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.aiPolicySet,
      operation: SET_SPACE_AI_POLICY_OPERATION,
      normalize: () => normalizeSpaceAiPolicy(spaceId, input),
      responseSchema: SpaceAiPolicy,
      run: async (tx, ctx, request, traceId) => {
        const [current] = await tx
          .select({ name: spaces.name, aiPolicy: spaces.aiPolicy })
          .from(spaces)
          .where(and(eq(spaces.workspaceId, ctx.workspaceId), eq(spaces.id, request.spaceId), isNull(spaces.archivedAt)))
          .for('no key update');
        if (current === undefined) throw new DomainFailure(notFound('space'));
        if (current.aiPolicy !== request.aiPolicy) {
          await tx.update(spaces).set({ aiPolicy: request.aiPolicy }).where(and(eq(spaces.workspaceId, ctx.workspaceId), eq(spaces.id, request.spaceId)));
          await tx.insert(activity).values({
            workspaceId: ctx.workspaceId,
            actorId: ctx.actorId,
            operation: SET_SPACE_AI_POLICY_OPERATION,
            itemId: null,
            before: { spaceId: request.spaceId, aiPolicy: current.aiPolicy },
            after: { spaceId: request.spaceId, aiPolicy: request.aiPolicy },
            revision: null,
            traceId,
            sessionId: null,
          });
        }
        return SpaceAiPolicy.parse({ spaceId: request.spaceId, name: current.name, aiPolicy: request.aiPolicy });
      },
    },
    FEATURES.ai,
  );
}

export async function getAiPolicies(db: Database, context: ExecutionContextInput): Promise<ListAiPoliciesOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.aiPolicyList, spanAttributes(ctx, FEATURES.ai), async (span) =>
    inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const rows = await tx
        .select({ spaceId: spaces.id, name: spaces.name, aiPolicy: spaces.aiPolicy })
        .from(spaces)
        .where(and(eq(spaces.workspaceId, ctx.workspaceId), isNull(spaces.archivedAt)))
        .orderBy(asc(spaces.position), asc(spaces.id));
      span.setAttribute(ATTRIBUTES.aiResultCount, rows.length);
      return ListAiPoliciesOutput.parse({ spaces: rows });
    }),
  );
}
