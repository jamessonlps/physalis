import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { apiNodeArgs } from '../api-process.ts';
import { ApiClient, type Target } from '../api-client.ts';
import { runProof } from '../lifecycle.ts';
import { run } from '../run.ts';
import { createStackConfig, migrateAndSeed, PROJECT, PROVE_ORIGIN, REPO_ROOT, SEED_EMAIL, startStack, teardownStack, type StackConfig } from '../stack.ts';
import { markdownTable } from '../stats.ts';
import { ProveError } from '../wait.ts';
import { nodeArgs, ARMS } from './arms.ts';
import { isoNow, sampler, ApiChild, commandLineArgs, formatDecimal, loadavgOneMin, signIn, timedGet, Jsonl, readingInMb, rowsByType, mb, percentilesText, runClients, PROBE } from './common.ts';
import { STATUS_CLASSES, statusClassOf, countStatus, rssGrowth, isError, slopeMbPerHour, percentile, noLeak, LEAK_RSS_MB, throughput, type Point } from './statistics.ts';
import { waitForIdleMachine } from './machine.ts';

const { values } = parseArgs({
  args: commandLineArgs(),
  options: {
    output: { type: 'string' },
    levels: { type: 'string', default: '4,16,64' },
    'level-minutes': { type: 'string', default: '3' },
    minutes: { type: 'string', default: '30' },
    'soak-clients': { type: 'string', default: '8' },
    'accept-processes': { type: 'boolean', default: false },
  },
});

const VOLUME_WORKSPACE = 'Aurora Studio';
const TERMS = { rare: 'zirconita', common: 'report', long: 'homologation' } as const;
const SEARCH_REQUESTS = 100;

const WrittenVolume = z.object({ workspaceId: z.string(), listIds: z.array(z.string()), tasksCreated: z.number(), activityCreated: z.number(), seconds: z.number() });

async function dbSize(): Promise<number> {
  const { stdout } = await run('docker', ['exec', `${PROJECT}-postgres-1`, 'psql', '-U', 'prove', '-d', 'prove', '-XAtc', "select pg_database_size('prove')"], { cwd: REPO_ROOT });
  return Number(stdout.trim());
}

await runProof('bench:load', async (onCleanup) => {
  const output = values.output;
  if (output === undefined) throw new ProveError('missing --output <folder>');
  const levels = values.levels.split(',').filter((level) => level !== '').map(Number);
  const levelMs = Number(values['level-minutes']) * 60_000;
  const soakMs = Number(values.minutes) * 60_000;
  const soakClients = Number(values['soak-clients']);
  const jsonl = new Jsonl(output, 'load.jsonl');
  const report: string[] = [`# bench:load (${isoNow()})`, ''];
  const findings: string[] = [];

  const machine = await waitForIdleMachine('load', [PROJECT], { acceptProcesses: values['accept-processes'] });
  const config: StackConfig = await createStackConfig();
  onCleanup(() => teardownStack(config));
  await startStack(config);
  await migrateAndSeed(config);
  const base = ARMS.find((arm) => arm.name === 'base');
  if (base === undefined) throw new ProveError('no base arm');
  const args = nodeArgs(base, apiNodeArgs(false), PROBE, 'src/main.ts');

  const passThrough = new ApiChild(config, args);
  onCleanup(() => passThrough.stop());
  await passThrough.waitHealthy(config);
  const session = await signIn(config.apiUrl, PROVE_ORIGIN, SEED_EMAIL, config.seedPassword);
  await passThrough.stop();
  const workspaceId = session.me.workspaces.find((workspace) => workspace.name === VOLUME_WORKSPACE)?.id;
  if (workspaceId === undefined) throw new ProveError(`the seed has no workspace ${VOLUME_WORKSPACE}`);

  const sizeBefore = await dbSize();
  console.log('[load] writing the volume database');
  const written = await run(process.execPath, ['packages/testing/src/seed-volume-main.ts', '--workspace', workspaceId], {
    cwd: REPO_ROOT,
    env: { PATH: process.env['PATH'] ?? '', DATABASE_URL: config.databaseUrl },
    timeoutMs: 3_600_000,
  });
  const volume = WrittenVolume.parse(JSON.parse(written.stdout.trim().split('\n').pop() ?? '{}'));
  const sizeAfter = await dbSize();
  jsonl.write({ at: 'volume', time: isoNow(), tasks: volume.tasksCreated, activities: volume.activityCreated, lists: volume.listIds.length, seconds: volume.seconds, dbBeforeMb: mb(sizeBefore), dbAfterMb: mb(sizeAfter), machine });
  report.push(
    `Volume: ${String(volume.tasksCreated)} tasks, ${String(volume.listIds.length)} lists and ${String(volume.activityCreated)} activity written in ${formatDecimal(volume.seconds)} s; database from ${formatDecimal(mb(sizeBefore))} MB to ${formatDecimal(mb(sizeAfter))} MB (pg_database_size).`,
    '',
  );

  const api = new ApiChild(config, args);
  onCleanup(() => api.stop());
  await api.waitHealthy(config);
  const idle = await api.read(true);
  jsonl.write({ at: 'idle', time: isoNow(), load: loadavgOneMin(), ...readingInMb(idle) });

  const maxClients = Math.max(soakClients, ...levels);
  const clients: { api: ApiClient; target: Target }[] = [];
  for (let index = 0; index < maxClients; index += 1) {
    const client = new ApiClient(config.apiUrl);
    await client.login(config.seedPassword);
    const listId = volume.listIds[index % volume.listIds.length];
    if (listId === undefined) throw new ProveError('the volume has no lists');
    clients.push({ api: client, target: { workspaceId, listId } });
  }

  let samples: { t: number; rss: number }[] = [];
  const rss = sampler(2000, async () => {
    const reading = await api.read(false);
    samples.push({ t: performance.now(), rss: mb(reading.rss) });
  });
  onCleanup(() => rss.stop());
  const blockPeak = (): number => {
    const peak = samples.length === 0 ? 0 : Math.max(...samples.map((sample) => sample.rss));
    samples = [];
    return peak;
  };

  const levelRows: string[][] = [];
  const byType: string[] = [];
  for (const level of levels) {
    const time = isoNow();
    const loadBefore = loadavgOneMin();
    blockPeak();
    console.log(`[load] ${String(level)} clients for ${String(levelMs / 60_000)} min`);
    const round = await runClients(clients.slice(0, level), levelMs);
    const peak = blockPeak();
    const after = await api.read(true);
    const counts = countStatus(round.requests.map((request) => request.status));
    const ms = round.requests.map((request) => request.ms);
    const errors = round.requests.filter((request) => isError(statusClassOf(request.status))).length;
    if (errors > 0) findings.push(`MEASUREMENT_FINDING: ${String(errors)} errors (5xx or network) with ${String(level)} clients; examples: ${round.errors.slice(0, 3).join(' | ')}`);
    jsonl.write({ at: 'level', level, time, loadBefore, loadAfter: loadavgOneMin(), durationMs: Math.round(round.durationMs), requests: round.requests.length, counts, peakRss: peak, errors: round.errors.slice(0, 20), afterGc: readingInMb(after) });
    levelRows.push([
      String(level),
      time.slice(11, 19),
      `${formatDecimal(loadBefore, 2)} → ${formatDecimal(loadavgOneMin(), 2)}`,
      String(round.requests.length),
      formatDecimal(throughput(round.requests.length, round.durationMs)),
      percentilesText(ms),
      STATUS_CLASSES.map((statusClass) => `${statusClass}: ${String(counts[statusClass])}`).join(', '),
      formatDecimal(peak),
      `${formatDecimal(mb(after.rss))} / ${formatDecimal(mb(after.heapUsed))}`,
    ]);
    byType.push(`With ${String(level)} clients (ms):`, '', markdownTable(['Type', 'n', 'p50', 'p95', 'p99'], rowsByType(round.requests)), '');
  }
  if (levelRows.length > 0) {
    report.push(
      'Concurrent load levels (each client on its own list, cycles of 100 requests of the mix):',
      '',
      markdownTable(['Clients', 'Time (UTC)', 'loadavg 1 min', 'Requests', 'Throughput (req/s)', 'p50 / p95 / p99 (ms)', 'Status', 'Peak RSS (MB)', 'After, with GC: RSS / heap used (MB)'], levelRows),
      '',
      ...byType,
    );
  }

  blockPeak();
  const searchTime = isoNow();
  const searchLoad = loadavgOneMin();
  const searchRows: string[][] = [];
  for (const [name, term] of Object.entries(TERMS)) {
    for (const route of ['search/tasks', 'search'] as const) {
      const times: number[] = [];
      const status: (number | null)[] = [];
      let items = 0;
      for (let call = 0; call < SEARCH_REQUESTS; call += 1) {
        const response = await timedGet(`${config.apiUrl}/workspaces/${workspaceId}/${route}?q=${encodeURIComponent(term)}&limit=50`, session.token);
        times.push(response.ms);
        status.push(response.status);
        if (call === 0 && response.status === 200) items = z.object({ items: z.array(z.unknown()) }).parse(JSON.parse(response.body)).items.length;
      }
      const counts = countStatus(status);
      if (counts['5xx'] + counts.network > 0 || counts['2xx'] !== SEARCH_REQUESTS) findings.push(`MEASUREMENT_FINDING: the ${route} search for "${term}" had non-2xx responses: ${JSON.stringify(counts)}`);
      jsonl.write({ at: 'search', time: isoNow(), route, term: name, items, counts, p50: percentile(times, 50), p95: percentile(times, 95) });
      searchRows.push([route === 'search' ? 'hybrid' : 'tasks (lexical)', `${name} ("${term}")`, String(items), formatDecimal(percentile(times, 50)), formatDecimal(percentile(times, 95)), STATUS_CLASSES.filter((statusClass) => counts[statusClass] > 0).map((statusClass) => `${statusClass}: ${String(counts[statusClass])}`).join(', ')]);
    }
  }
  const searchPeak = blockPeak();
  report.push(
    `Search latency with the volume (${searchTime.slice(11, 19)} UTC, loadavg ${formatDecimal(searchLoad, 2)}; ${String(SEARCH_REQUESTS)} sequential requests per row, limit=50; peak RSS during the search: ${formatDecimal(searchPeak)} MB):`,
    '',
    markdownTable(['Route', 'Term', 'Items', 'p50 (ms)', 'p95 (ms)', 'Status'], searchRows),
    '',
  );

  if (soakMs > 0) {
    const soakTime = isoNow();
    const soakLoad = loadavgOneMin();
    const start = performance.now();
    const heap: Point[] = [];
    const rssGc: Point[] = [];
    const withGc = sampler(30_000, async () => {
      const reading = await api.read(true);
      const t = performance.now() - start;
      heap.push({ t, mb: mb(reading.heapUsed) });
      rssGc.push({ t, mb: mb(reading.rss) });
      jsonl.write({ at: 'soak', time: isoNow(), t: Math.round(t), load: loadavgOneMin(), ...readingInMb(reading) });
    });
    onCleanup(() => withGc.stop());
    blockPeak();
    console.log(`[load] soak: ${String(soakClients)} clients for ${String(soakMs / 60_000)} min`);
    const round = await runClients(clients.slice(0, soakClients), soakMs);
    await withGc.stop();
    const peak = blockPeak();
    const counts = countStatus(round.requests.map((request) => request.status));
    const errors = round.requests.filter((request) => isError(statusClassOf(request.status))).length;
    if (errors > 0) findings.push(`MEASUREMENT_FINDING: ${String(errors)} errors (5xx or network) in the soak; examples: ${round.errors.slice(0, 3).join(' | ')}`);
    const slope = heap.length >= 10 ? slopeMbPerHour(heap) : undefined;
    const growth = rssGrowth(rssGc, 5 * 60_000, 10 * 60_000);
    if (slope !== undefined && !noLeak(slope)) findings.push(`MEASUREMENT_FINDING: the used heap after GC grew ${formatDecimal(slope, 2)} MB per hour in the soak (limit of 2)`);
    if (growth !== undefined && growth > LEAK_RSS_MB) findings.push(`MEASUREMENT_FINDING: the RSS of the last 10 minutes of the soak was ${formatDecimal(growth)} MB above that of the 10 minutes after warmup (limit of 15)`);
    const ms = round.requests.map((request) => request.ms);
    jsonl.write({ at: 'soak-end', time: isoNow(), durationMs: Math.round(round.durationMs), requests: round.requests.length, counts, peakRss: peak, slope, growth });
    const first = heap[0];
    const last = heap[heap.length - 1];
    report.push(
      `Soak (${soakTime.slice(11, 19)} UTC, loadavg ${formatDecimal(soakLoad, 2)} → ${formatDecimal(loadavgOneMin(), 2)}; ${String(soakClients)} clients for ${String(soakMs / 60_000)} min):`,
      '',
      markdownTable(
        ['Requests', 'Throughput (req/s)', 'p50 / p95 / p99 (ms)', 'Status', 'Peak RSS (MB)', 'Heap used after GC: first → last (MB)', 'Heap slope (MB/h)', 'RSS: end − beginning after warmup (MB)', 'Points'],
        [
          [
            String(round.requests.length),
            formatDecimal(throughput(round.requests.length, round.durationMs)),
            percentilesText(ms),
            STATUS_CLASSES.map((statusClass) => `${statusClass}: ${String(counts[statusClass])}`).join(', '),
            formatDecimal(peak),
            first === undefined || last === undefined ? '—' : `${formatDecimal(first.mb)} → ${formatDecimal(last.mb)}`,
            slope === undefined ? 'fewer than 10 points' : formatDecimal(slope, 2),
            growth === undefined ? 'soak too short' : formatDecimal(growth),
            String(heap.length),
          ],
        ],
      ),
      '',
      'RSS and used heap after GC every 30 s (MB):',
      '',
      markdownTable(
        ['Minute', 'RSS', 'Heap used'],
        heap.map((point, index) => [formatDecimal(point.t / 60_000), formatDecimal(rssGc[index]?.mb ?? 0), formatDecimal(point.mb)]),
      ),
      '',
    );
  }
  await rss.stop();

  report.push(...(findings.length > 0 ? findings : ['No MEASUREMENT_FINDING: no 5xx, no network failure and no sign of a leak.']), '');
  const text = report.join('\n');
  writeFileSync(resolve(output, 'load.md'), `${text}\n`);
  console.log(text);
});
