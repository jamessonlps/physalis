import type { MetricAttributeKey } from './metric-attributes.ts';

export const METRIC_NAMES = {
  genAiTokenUsage: 'gen_ai.client.token.usage',
  genAiOperationDuration: 'gen_ai.client.operation.duration',
  processMemoryUsage: 'process.memory.usage',
  aiCost: 'physalis.ai.cost',
  aiBudgetLimit: 'physalis.ai.budget.limit',
  chatAnswers: 'physalis.chat.answers',
  chatToolCalls: 'physalis.chat.tool_calls',
  searchRequests: 'physalis.search.requests',
  mcpToolCalls: 'physalis.mcp.tool_calls',
  mcpRateLimited: 'physalis.mcp.rate_limited',
  eventsStreams: 'physalis.events.streams',
  authLogins: 'physalis.auth.logins',
  queueJobs: 'physalis.queue.jobs',
  queueJobDuration: 'physalis.queue.job.duration',
  queueDepth: 'physalis.queue.depth',
  collabConnections: 'physalis.collab.connections',
  collabDocOps: 'physalis.collab.doc_ops',
  backupRuns: 'physalis.backup.runs',
  backupDuration: 'physalis.backup.duration',
  backupSize: 'physalis.backup.size',
  backupLastSuccess: 'physalis.backup.last_success',
} as const;

export type MetricName = (typeof METRIC_NAMES)[keyof typeof METRIC_NAMES];

export type MetricKind = 'counter' | 'up_down_counter' | 'histogram' | 'gauge' | 'observable_gauge';

export interface MetricDefinition {
  readonly kind: MetricKind;
  readonly unit: string;
  readonly description: string;
  readonly buckets?: readonly number[];
  readonly attributes: readonly MetricAttributeKey[];
}

const TOKEN_BUCKETS = [1, 4, 16, 64, 256, 1024, 4096, 16384, 65536, 262144, 1048576] as const;
const GEN_AI_SECONDS_BUCKETS = [0.01, 0.02, 0.04, 0.08, 0.16, 0.32, 0.64, 1.28, 2.56, 5.12, 10.24, 20.48, 40.96, 81.92] as const;
const JOB_SECONDS_BUCKETS = [0.01, 0.05, 0.1, 0.5, 1, 2.5, 5, 10, 30, 60, 300, 900] as const;
const BACKUP_SECONDS_BUCKETS = [1, 5, 15, 30, 60, 120, 300, 600, 1800, 3600] as const;

const GEN_AI_ATTRIBUTES = [
  'gen_ai.operation.name',
  'gen_ai.provider.name',
  'gen_ai.request.model',
  'physalis.feature',
] as const;

export const METRIC_CATALOG = {
  [METRIC_NAMES.genAiTokenUsage]: {
    kind: 'histogram',
    unit: '{token}',
    description: 'Input and output tokens of each AI model call (the same number recorded in the budget).',
    buckets: TOKEN_BUCKETS,
    attributes: [...GEN_AI_ATTRIBUTES, 'gen_ai.token.type'],
  },
  [METRIC_NAMES.genAiOperationDuration]: {
    kind: 'histogram',
    unit: 's',
    description: 'Duration of each AI model call, without the budget reservation or settlement; a failed one carries error.type.',
    buckets: GEN_AI_SECONDS_BUCKETS,
    attributes: [...GEN_AI_ATTRIBUTES, 'error.type'],
  },
  [METRIC_NAMES.processMemoryUsage]: {
    kind: 'observable_gauge',
    unit: 'By',
    description: 'Resident memory (RSS) of the process.',
    attributes: [],
  },
  [METRIC_NAMES.aiCost]: {
    kind: 'counter',
    unit: '{micro_usd}',
    description: 'Settled cost of the AI calls, in micro-dollars (divide by 1,000,000 for dollars).',
    attributes: ['gen_ai.provider.name', 'gen_ai.request.model', 'physalis.feature'],
  },
  [METRIC_NAMES.aiBudgetLimit]: {
    kind: 'observable_gauge',
    unit: '{micro_usd}',
    description: 'AI spend limit of the environment, in micro-dollars, by provider and period (for now, only the daily one exists).',
    attributes: ['physalis.budget.period', 'gen_ai.provider.name'],
  },
  [METRIC_NAMES.chatAnswers]: {
    kind: 'counter',
    unit: '{answer}',
    description: 'AI chat answers, by outcome (done, stopped, failed, refused) and provider kind (cloud, local).',
    attributes: ['physalis.outcome', 'physalis.provider.kind'],
  },
  [METRIC_NAMES.chatToolCalls]: {
    kind: 'counter',
    unit: '{call}',
    description: 'AI chat tool calls, by tool and outcome (ok, error).',
    attributes: ['physalis.tool', 'physalis.outcome'],
  },
  [METRIC_NAMES.searchRequests]: {
    kind: 'counter',
    unit: '{request}',
    description: 'Hybrid searches, with or without a degraded semantic layer.',
    attributes: ['physalis.search.degraded'],
  },
  [METRIC_NAMES.mcpToolCalls]: {
    kind: 'counter',
    unit: '{call}',
    description: 'MCP server tool calls, by tool and outcome (ok, error).',
    attributes: ['physalis.tool', 'physalis.outcome'],
  },
  [METRIC_NAMES.mcpRateLimited]: {
    kind: 'counter',
    unit: '{request}',
    description: 'MCP requests refused with 429 by the per-token limit.',
    attributes: [],
  },
  [METRIC_NAMES.eventsStreams]: {
    kind: 'up_down_counter',
    unit: '{stream}',
    description: 'Real-time SSE streams open right now.',
    attributes: [],
  },
  [METRIC_NAMES.authLogins]: {
    kind: 'counter',
    unit: '{login}',
    description: 'Login attempts, by method (password, google) and outcome (ok, failed, limited).',
    attributes: ['physalis.auth.method', 'physalis.outcome'],
  },
  [METRIC_NAMES.queueJobs]: {
    kind: 'counter',
    unit: '{job}',
    description: 'Queue job attempts, by queue and outcome (ok, retry, failed, dead, discarded).',
    attributes: ['physalis.queue', 'physalis.outcome'],
  },
  [METRIC_NAMES.queueJobDuration]: {
    kind: 'histogram',
    unit: 's',
    description: 'Duration of each job attempt, by queue and outcome.',
    buckets: JOB_SECONDS_BUCKETS,
    attributes: ['physalis.queue', 'physalis.outcome'],
  },
  [METRIC_NAMES.queueDepth]: {
    kind: 'observable_gauge',
    unit: '{job}',
    description: 'Jobs in the queue right now, by queue and state (created, retry, active, dead).',
    attributes: ['physalis.queue', 'physalis.queue.state'],
  },
  [METRIC_NAMES.collabConnections]: {
    kind: 'up_down_counter',
    unit: '{connection}',
    description: 'WebSocket connections open on the collaboration server.',
    attributes: [],
  },
  [METRIC_NAMES.collabDocOps]: {
    kind: 'counter',
    unit: '{operation}',
    description: 'Doc operations applied by the collaboration server, by outcome (applied, failed).',
    attributes: ['physalis.outcome'],
  },
  [METRIC_NAMES.backupRuns]: {
    kind: 'counter',
    unit: '{run}',
    description: 'Backup runs, by trigger and outcome (ok, failed).',
    attributes: ['physalis.trigger', 'physalis.outcome'],
  },
  [METRIC_NAMES.backupDuration]: {
    kind: 'histogram',
    unit: 's',
    description: 'Duration of each backup run, by trigger.',
    buckets: BACKUP_SECONDS_BUCKETS,
    attributes: ['physalis.trigger'],
  },
  [METRIC_NAMES.backupSize]: {
    kind: 'gauge',
    unit: 'By',
    description: 'Size of the last completed backup, by trigger.',
    attributes: ['physalis.trigger'],
  },
  [METRIC_NAMES.backupLastSuccess]: {
    kind: 'observable_gauge',
    unit: 's',
    description: 'When the last successful backup finished, in seconds since the epoch (1970).',
    attributes: [],
  },
} as const satisfies Record<MetricName, MetricDefinition>;

export type MetricNameOf<K extends MetricKind> = {
  [N in MetricName]: (typeof METRIC_CATALOG)[N]['kind'] extends K ? N : never;
}[MetricName];

const NAMES: ReadonlySet<string> = new Set(Object.values(METRIC_NAMES));

export function isMetricName(value: string): value is MetricName {
  return NAMES.has(value);
}
