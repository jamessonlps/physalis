import './zod-runtime.ts';
import { z } from 'zod';
import { TraceId } from './context.ts';
import { IsoDateTime } from './tasks.ts';

export const EVAL_CATEGORIES = ['single_source', 'multi_source', 'alias', 'obsolete', 'filtered', 'false_premise'] as const;
export const EvalCategory = z.enum(EVAL_CATEGORIES);
export type EvalCategory = z.infer<typeof EvalCategory>;

export const EVAL_ANSWERED_CATEGORIES = ['single_source', 'multi_source', 'alias', 'obsolete', 'filtered'] as const;
export type EvalAnsweredCategory = (typeof EVAL_ANSWERED_CATEGORIES)[number];

export const EVAL_KS = [1, 3, 5, 10] as const;
export type EvalK = (typeof EVAL_KS)[number];

export const EVAL_RUN_KINDS = ['retrieval', 'answers'] as const;
export const EvalRunKind = z.enum(EVAL_RUN_KINDS);
export type EvalRunKind = z.infer<typeof EvalRunKind>;

export const EVAL_RUN_STATUSES = ['running', 'completed', 'failed'] as const;
export const EvalRunStatus = z.enum(EVAL_RUN_STATUSES);
export type EvalRunStatus = z.infer<typeof EvalRunStatus>;

const Ratio = z.number().min(0).max(1);
const Count = z.int().min(0);

const PerK = z.strictObject({ '1': Ratio, '3': Ratio, '5': Ratio, '10': Ratio });

export const EvalScore = z.strictObject({
  questions: Count,
  hitAt: PerK,
  recallAt: PerK,
  mrr: Ratio,
});
export type EvalScore = z.infer<typeof EvalScore>;

export const EvalAbstention = z.strictObject({ total: Count, correct: Count, rate: Ratio });
export type EvalAbstention = z.infer<typeof EvalAbstention>;

export const EvalMetrics = z.strictObject({
  overall: EvalScore,
  byCategory: z.strictObject({
    single_source: EvalScore,
    multi_source: EvalScore,
    alias: EvalScore,
    obsolete: EvalScore,
    filtered: EvalScore,
  }),
  abstention: EvalAbstention,
  wrongAbstentions: Count,
  staleAhead: Count,
});
export type EvalMetrics = z.infer<typeof EvalMetrics>;

export const EVAL_BRAIN_VERSION_MAX = 200;

export const EvalEmbeddingSpace = z.strictObject({
  provider: z.string().regex(/^[a-z][a-z0-9_]*$/),
  model: z.string().trim().min(1).max(200),
  dimension: z.int().min(1),
});
export type EvalEmbeddingSpace = z.infer<typeof EvalEmbeddingSpace>;

const RunFields = {
  kind: EvalRunKind,
  brainVersion: z.string().trim().min(1).max(EVAL_BRAIN_VERSION_MAX),
  datasetHash: z.string().regex(/^[0-9a-f]{64}$/),
  embeddingSpace: EvalEmbeddingSpace.nullable(),
  startedAt: IsoDateTime,
  finishedAt: IsoDateTime,
  questions: Count,
  costMicros: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
  latencyP95Ms: Count.nullable(),
  traceId: TraceId.nullable(),
};

export const RecordEvalRunInput = z.discriminatedUnion('status', [
  z.strictObject({ ...RunFields, status: z.literal('completed'), metrics: EvalMetrics, errorCode: z.null() }),
  z.strictObject({ ...RunFields, status: z.literal('failed'), metrics: EvalMetrics.nullable(), errorCode: z.string().regex(/^[a-z][a-z0-9_]*$/).max(100) }),
]);
export type RecordEvalRunInput = z.input<typeof RecordEvalRunInput>;
export type ParsedRecordEvalRunInput = z.output<typeof RecordEvalRunInput>;

export const EvalRunOutput = z.strictObject({
  id: z.uuid(),
  kind: EvalRunKind,
  status: EvalRunStatus,
  brainVersion: z.string(),
  datasetHash: z.string(),
  embeddingSpaceId: z.uuid().nullable(),
  startedAt: IsoDateTime,
  finishedAt: IsoDateTime,
  questions: Count,
  metrics: EvalMetrics.nullable(),
  costMicros: Count,
  latencyP95Ms: Count.nullable(),
  traceId: TraceId.nullable(),
  errorCode: z.string().nullable(),
});
export type EvalRunOutput = z.infer<typeof EvalRunOutput>;
