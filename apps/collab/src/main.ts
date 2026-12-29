import { DOC_OPS, openCollabStore, openQueueRuntime } from '@physalis/core';
import { createLogger, startTelemetry } from '@physalis/telemetry';
import { collabClosers } from './closers.ts';
import { readCollabEnv } from './env.ts';
import { errorTypeOf } from './log.ts';
import { createDocOpsHandler } from './operations.ts';
import { createCollabServer } from './server.ts';
import { installShutdown } from './shutdown.ts';

const env = readCollabEnv(process.env);
const telemetry = startTelemetry(env.telemetry);
const log = createLogger();
const store = openCollabStore(env.databaseUrl);
const server = createCollabServer({
  store,
  allowedOrigins: env.allowedOrigins,
  debounceMs: env.debounceMs,
  idleUnloadMs: env.idleUnloadSeconds * 1000,
  health: () => runtime.health(),
  log,
});
const runtime = openQueueRuntime(env.databaseUrl, { queues: [DOC_OPS], handlers: [createDocOpsHandler({ store, server, log })], log });
const stopTimeoutMs = env.stopTimeoutSeconds * 1000;
try {
  await runtime.start();
  await server.republishStale();
  await server.listen(env.port, env.host);
} catch (error) {
  log.error({ error_type: errorTypeOf(error) }, 'collab failed to start');
  for (const closer of collabClosers({ runtime, server, store, telemetry, stopTimeoutMs })) await closer.close().catch(() => undefined);
  process.exit(1);
}
log.info({ port: env.port }, 'collab running');
void server.upgradeStale().catch((error: unknown) => { log.error({ error_type: errorTypeOf(error) }, 'schema sweep stopped'); });
installShutdown(process, collabClosers({ runtime, server, store, telemetry, stopTimeoutMs }), log, (code) => process.exit(code));
