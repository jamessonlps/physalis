import { arch, cpus, platform, release, totalmem } from 'node:os';
import { ApiClient } from './api-client.ts';
import { ApiProcess } from './api-process.ts';
import { runProof, type Cleanup } from './lifecycle.ts';
import { describeMix, runLoad } from './load-mix.ts';
import { createStackConfig, migrateAndSeed, startStack, teardownStack, type StackConfig } from './stack.ts';
import {
  evaluateMemory,
  markdownTable,
  MEMORY_IDLE_RSS_LIMIT_MB,
  MEMORY_LOADED_RSS_LIMIT_MB,
  MEMORY_RUNS,
  toMb,
  type MemoryReading,
  type MemoryRun,
} from './stats.ts';
import { ProveError } from './wait.ts';

const REQUESTS = 1000;

const mb = (bytes: number): string => toMb(bytes).toFixed(1);
const row = (label: string, reading: MemoryReading): string[] => [label, mb(reading.rss), mb(reading.heapUsed), mb(reading.heapTotal)];

async function measureRun(config: StackConfig, onCleanup: (cleanup: Cleanup) => void): Promise<MemoryRun> {
  const api = ApiProcess.start(config, { probe: true });
  onCleanup(() => api.stop());
  try {
    await api.waitHealthy(config);
    const idle = await api.memory();

    const client = new ApiClient(config.apiUrl);
    const me = await client.login(config.seedPassword);
    const workspace = me.workspaces[0];
    if (workspace === undefined) throw new ProveError('the seed user has no workspace');
    const target = await client.findTarget(workspace.id);
    await runLoad(client, target, REQUESTS, new Date().toISOString().slice(0, 10));
    const loaded = await api.memory();
    return { idle, loaded, peakRss: loaded.peakRss };
  } finally {
    await api.stop();
  }
}

await runProof('measure:memory', async (onCleanup) => {
  const config = await createStackConfig();
  onCleanup(() => teardownStack(config));
  await startStack(config);
  await migrateAndSeed(config);

  const runs: MemoryRun[] = [];
  for (let index = 0; index < MEMORY_RUNS; index += 1) {
    console.log(`[measure] boot ${String(index + 1)} of ${String(MEMORY_RUNS)}: ${String(REQUESTS)} requests of the screen mix, one at a time`);
    runs.push(await measureRun(config, onCleanup));
  }

  const verdict = evaluateMemory(runs);
  const cpu = cpus();
  console.log(
    markdownTable(
      ['Boot', 'Idle RSS (MB)', 'RSS after load (MB)', 'Peak RSS (MB)'],
      runs.map((run, index) => [String(index + 1), mb(run.idle.rss), mb(run.loaded.rss), mb(run.peakRss)]),
    ),
  );
  console.log('');
  console.log(
    markdownTable(
      ['Median of the boots', 'RSS (MB)', 'Heap used (MB)', 'Heap total (MB)'],
      [row('Idle, right after boot', verdict.median.idle), row(`After ${String(REQUESTS)} requests`, verdict.median.loaded)],
    ),
  );
  console.log('');
  console.log(`- Load (${String(REQUESTS)} requests per boot, one at a time, in the same order in all of them): ${describeMix()}.`);
  console.log(`- Node ${process.version}, ${platform()} ${release()} (${arch()}), ${String(cpu.length)} colors (${cpu[0]?.model ?? 'unknown'}), ${mb(totalmem())} MB of RAM.`);
  console.log(`- Median of ${String(MEMORY_RUNS)} API boots, each with ${String(REQUESTS)} requests. Heap and RSS read at the same instant, inside the API process, after a forced GC (node --expose-gc); only the API process is measured.`);
  console.log(`- Peak RSS: the maxRSS (process.resourceUsage) read inside the API after the load (informational, no limit).`);
  console.log(`- Target: idle RSS up to ${String(MEMORY_IDLE_RSS_LIMIT_MB)} MB and after the load up to ${String(MEMORY_LOADED_RSS_LIMIT_MB)} MB (medians).`);
  console.log(verdict.resultLine);
  if (!verdict.ok) throw new ProveError(`above the memory target:\n- ${verdict.problems.join('\n- ')}`);
});
