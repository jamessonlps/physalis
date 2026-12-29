import { ApiClient, type Timed } from './api-client.ts';
import { ApiProcess } from './api-process.ts';
import { runProof } from './lifecycle.ts';
import { readRssBytes } from './rss.ts';
import { evaluateFailOpen, FAIL_OPEN_REQUESTS, toMb, type FailOpenSample } from './stats.ts';
import {
  createStackConfig,
  grafanaClient,
  migrateAndSeed,
  PROVE_SERVICE_NAME,
  startStack,
  stopLgtm,
  teardownStack,
  type StackConfig,
} from './stack.ts';
import { analyzeCreateTaskTrace, missingInTrace, type TraceVerdict } from './trace-analysis.ts';
import { ProveError, waitUntil, WAIT_LIMIT_MS } from './wait.ts';

const TRACE_ID = /^[0-9a-f]{32}$/;

async function createTracedTask(client: ApiClient, config: StackConfig): Promise<string> {
  const me = await client.login(config.seedPassword);
  const workspace = me.workspaces[0];
  if (workspace === undefined) throw new ProveError('the seed user has no workspace');
  const target = await client.findTarget(workspace.id);
  const created = await client.createTask(target, 'Task traced by the proof');
  if (created.status !== 201 || created.task === undefined) {
    throw new ProveError(`the task POST should return 201, got ${String(created.status)}`);
  }
  if (created.traceId === null || !TRACE_ID.test(created.traceId)) {
    throw new ProveError(`the response X-Trace-Id does not have 32 hex digits: ${String(created.traceId)}`);
  }
  return created.traceId;
}

async function proveTrace(config: StackConfig, traceId: string): Promise<void> {
  const grafana = grafanaClient(config);
  const seen: { foundInStore: boolean; verdict: TraceVerdict } = {
    foundInStore: false,
    verdict: { hasHttp: false, hasDomain: false, hasSql: false, chainOk: false },
  };
  try {
    await waitUntil(`trace ${traceId} in Tempo with HTTP, task.create and SQL chained`, async () => {
      const spans = await grafana.fetchTrace(traceId);
      seen.foundInStore = spans !== undefined;
      seen.verdict = analyzeCreateTaskTrace(spans ?? [], traceId);
      const { hasHttp, hasDomain, hasSql, chainOk } = seen.verdict;
      return hasHttp && hasDomain && hasSql && chainOk;
    });
  } finally {
    const { hasHttp, hasDomain, hasSql, chainOk } = seen.verdict;
    if (seen.foundInStore) console.log(`TRACE_ID=${traceId}`);
    if (hasHttp) console.log('TRACE_HAS_HTTP=1');
    if (hasDomain) console.log('TRACE_HAS_DOMAIN=1');
    if (hasSql) console.log('TRACE_HAS_SQL=1');
    if (chainOk) console.log('TRACE_CHAIN_OK=1');
  }
  const missing = missingInTrace(seen.verdict);
  if (missing.length > 0) throw new ProveError(`trace ${traceId} is missing: ${missing.join('; ')}`);
}

async function proveLog(config: StackConfig, traceId: string, since: Date): Promise<void> {
  const grafana = grafanaClient(config);
  await waitUntil(`a log line with trace_id=${traceId} in Loki`, async () => {
    const lines = await grafana.queryLogs({ serviceName: PROVE_SERVICE_NAME, traceId, since, until: new Date(Date.now() + 60_000) });
    return lines.some((entry) => entry.line === 'request' && entry.fields['trace_id'] === traceId);
  });
  console.log('LOG_CORRELATED=1');
}

async function runRequests(client: ApiClient, workspaceId: string, listId: string): Promise<FailOpenSample[]> {
  const deadline = Date.now() + WAIT_LIMIT_MS;
  const samples: FailOpenSample[] = [];
  for (let index = 0; index < FAIL_OPEN_REQUESTS; index += 1) {
    if (Date.now() > deadline) throw new ProveError(`Missing, in 60 s: finishing the ${String(FAIL_OPEN_REQUESTS)} requests (only ${String(index)} finished)`);
    const sample: Timed =
      index % 2 === 0
        ? await client.createTask({ workspaceId, listId }, `Task with LGTM stopped ${String(index)}`)
        : await client.searchTasks(workspaceId, 'LGTM down');
    samples.push({ status: sample.status, ms: sample.ms });
  }
  return samples;
}

async function proveFailOpen(config: StackConfig, api: ApiProcess, client: ApiClient): Promise<void> {
  const me = await client.login(config.seedPassword);
  const workspace = me.workspaces[0];
  if (workspace === undefined) throw new ProveError('the seed user has no workspace');
  const target = await client.findTarget(workspace.id);

  const rssBefore = await readRssBytes(api.pid);
  console.log('[prove] stopping the lgtm container');
  await stopLgtm(config);
  console.log(`[prove] ${String(FAIL_OPEN_REQUESTS)} requests with the LGTM stopped`);
  const samples = await runRequests(client, target.workspaceId, target.listId);
  if (api.exited) throw new ProveError(`the API died with the LGTM stopped\n${api.recentOutput()}`);
  const rssAfter = await readRssBytes(api.pid);

  const verdict = evaluateFailOpen(samples, rssBefore, rssAfter);
  console.log(
    `[prove] fail-open: ${String(samples.length)} requests, median ${verdict.medianMs.toFixed(1)} ms, ` +
      `RSS ${toMb(rssBefore).toFixed(1)} MB -> ${toMb(rssAfter).toFixed(1)} MB (${verdict.rssGrowthMb >= 0 ? '+' : ''}${verdict.rssGrowthMb.toFixed(1)} MB)`,
  );
  if (!verdict.ok) throw new ProveError(`fail-open failed: ${verdict.problems.join('; ')}`);
  console.log('FAIL_OPEN_OK=1');
}

await runProof('prove:trace', async (onCleanup) => {
  const config = await createStackConfig();
  onCleanup(() => teardownStack(config));
  await startStack(config);
  await migrateAndSeed(config);

  const api = ApiProcess.start(config);
  onCleanup(() => api.stop());
  await api.waitHealthy(config);
  console.log(`[prove] API up at ${config.apiUrl}`);

  const client = new ApiClient(config.apiUrl);
  const startedAt = new Date(Date.now() - 60_000);
  const traceId = await createTracedTask(client, config);
  await proveTrace(config, traceId);
  await proveLog(config, traceId, startedAt);
  await proveFailOpen(config, api, client);
});
