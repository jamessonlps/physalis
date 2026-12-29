import { EvalRunOutput, RecordEvalRunInput, validation, type ExecutionContextInput, type ParsedRecordEvalRunInput } from '@physalis/contracts';
import { embeddingSpaces, evalRuns, type Database } from '@physalis/db';
import { SPAN_NAMES } from '@physalis/telemetry';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { EMBEDDING_METRIC, PREPARATION_VERSION } from '../domain/chunking.ts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { RECORD_EVAL_RUN_OPERATION } from '../domain/eval-runs.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import { toPersistenceError, type Transaction } from '../../../shared/persistence/index.ts';

const CHECK_VIOLATION = '23514';

const SpaceRow = z.object({ id: z.uuid() });

async function resolveSpace(tx: Transaction, workspaceId: string, request: ParsedRecordEvalRunInput): Promise<string | null> {
  const space = request.embeddingSpace;
  if (space === null) return null;
  const [row] = await tx
    .select({ id: embeddingSpaces.id })
    .from(embeddingSpaces)
    .where(
      and(
        eq(embeddingSpaces.workspaceId, workspaceId),
        eq(embeddingSpaces.provider, space.provider),
        eq(embeddingSpaces.model, space.model),
        eq(embeddingSpaces.dimension, space.dimension),
        eq(embeddingSpaces.preparationVersion, PREPARATION_VERSION),
        eq(embeddingSpaces.metric, EMBEDDING_METRIC),
      ),
    );
  if (row === undefined) throw new DomainFailure(validation([{ path: ['embeddingSpace'], code: 'embedding_space_unknown' }]));
  return SpaceRow.parse(row).id;
}

const StoredRun = z.object({
  id: z.uuid(),
  kind: z.enum(['retrieval', 'answers']),
  status: z.enum(['running', 'completed', 'failed']),
  brainVersion: z.string(),
  datasetHash: z.string(),
  embeddingSpaceId: z.uuid().nullable(),
  startedAt: z.date(),
  finishedAt: z.date(),
  questions: z.int(),
  metrics: z.unknown(),
  costMicros: z.int(),
  latencyP95Ms: z.int().nullable(),
  traceId: z.string().nullable(),
  errorCode: z.string().nullable(),
});

export async function recordEvalRun(db: Database, context: ExecutionContextInput, input: unknown, idempotencyKey: string): Promise<{ response: EvalRunOutput; replayed: boolean }> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.evalRecord,
      operation: RECORD_EVAL_RUN_OPERATION,
      normalize: () => parseOrFail(RecordEvalRunInput, input),
      responseSchema: EvalRunOutput,
      run: async (tx, ctx, request) => {
        const embeddingSpaceId = await resolveSpace(tx, ctx.workspaceId, request);
        let inserted: unknown;
        try {
          [inserted] = await tx
            .insert(evalRuns)
            .values({
              workspaceId: ctx.workspaceId,
              kind: request.kind,
              status: request.status,
              brainVersion: request.brainVersion,
              datasetHash: request.datasetHash,
              embeddingSpaceId,
              startedAt: new Date(request.startedAt),
              finishedAt: new Date(request.finishedAt),
              questions: request.questions,
              metrics: request.metrics,
              costMicros: request.costMicros,
              latencyP95Ms: request.latencyP95Ms,
              traceId: request.traceId,
              errorCode: request.errorCode,
            })
            .returning();
        } catch (error) {
          if (toPersistenceError(error).code === CHECK_VIOLATION) throw new DomainFailure(validation([{ path: [], code: 'eval_run_check' }]));
          throw error;
        }
        const row = StoredRun.parse(inserted);
        return EvalRunOutput.parse({ ...row, startedAt: row.startedAt.toISOString(), finishedAt: row.finishedAt.toISOString() });
      },
    },
    FEATURES.golden,
  );
}
