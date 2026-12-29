import { createAiRuntime } from '@physalis/ai';
import { openJobBindings, openQueueRuntime, QUEUES } from '@physalis/core';
import { createLogger, startTelemetry } from '@physalis/telemetry';
import { workerClosers } from './closers.ts';
import { createEmbeddingPort } from './embedding.ts';
import { readWorkerEnv } from './env.ts';
import { startHeartbeat } from './heartbeat.ts';
import { registerQueueDepth } from './metrics.ts';
import { installShutdown } from './shutdown.ts';

const env = readWorkerEnv(process.env);
const telemetry = startTelemetry(env.telemetry);
const log = createLogger();
const ai = createAiRuntime({ env: env.ai });
const bindings = openJobBindings(env.databaseUrl, {
  ...env.jobs,
  embedding: (budget) => createEmbeddingPort({ runtime: ai, env: env.ai.embedding, budget, log }),
});
const tick = env.tickSeconds === undefined ? {} : { tickEverySeconds: env.tickSeconds };
const runtime = openQueueRuntime(env.databaseUrl, { queues: QUEUES, handlers: bindings.handlers, ticks: bindings.ticks, log, ...tick });
try {
  await runtime.start();
} catch (error) {
  log.error({ error_type: error instanceof Error ? error.constructor.name : typeof error }, 'worker failed to start');
  await bindings.close();
  await telemetry.shutdown();
  process.exit(1);
}
registerQueueDepth(runtime, log);
const { file, intervalSeconds } = env.heartbeat;
const heartbeat = file === undefined ? undefined : startHeartbeat({ file, intervalMs: intervalSeconds * 1000, health: runtime.health, now: () => new Date(), log });
log.info({ queues: QUEUES.length, handlers: bindings.handlers.length, ticks: bindings.ticks.length }, 'worker running');
const closers = workerClosers({ heartbeat, runtime, bindings, telemetry, stopTimeoutMs: env.stopTimeoutSeconds * 1000 });
installShutdown(process, closers, log, (code) => process.exit(code));
