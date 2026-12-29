import { createAiRuntimeResolver } from '@physalis/ai';
import { openCore } from '@physalis/core';
import { createLogger, startTelemetry } from '@physalis/telemetry';
import { lookup } from 'node:dns';
import { request } from 'node:https';
import { createApp } from './app.ts';
import { createClientMetadataFetcher } from './modules/agents/index.ts';
import { backupDepsFromEnv } from './modules/backup/env.ts';
import { createEventHub } from './modules/events/hub.ts';
import { readEnv } from './platform/env.ts';
import { createQueryEmbeddingPort } from './modules/brain/query-embedding.ts';
import { listen } from './platform/server.ts';
import { apiClosers, installShutdown } from './platform/shutdown.ts';

const env = readEnv(process.env);
const backup = backupDepsFromEnv(process.env);
const telemetry = startTelemetry(env.telemetry);
const logger = createLogger();
const ai = createAiRuntimeResolver({ env: env.ai });
const queryEmbedding = createQueryEmbeddingPort({ runtime: ai.base, env: env.ai.embedding, log: logger });
const coreOptions = { queryEmbedding, ...(env.storage === undefined ? {} : { storage: env.storage }), ...(env.secretsKey === undefined ? {} : { secretsKey: env.secretsKey }) };
const poolOptions = { onPoolError: (error: Error) => { logger.error({ error_type: error.name }, 'error on an idle database connection'); } };
const opened = openCore(env.databaseUrl, poolOptions, coreOptions);
const clock = { now: () => new Date() };
const events = createEventHub({ core: opened.core, clock, logger });
const oauthClientMetadata = createClientMetadataFetcher({ lookup, request });
const app = createApp({ core: opened.core, ai, clock, config: env.config, logger, events, oauthClientMetadata, ...backup });
const server = await listen(app, { port: env.port, host: env.host });
logger.info({ host: env.host, port: server.port }, 'api listening');

installShutdown(process, apiClosers({ events, server, core: opened, telemetry }), (code) => {
  process.exit(code);
});
