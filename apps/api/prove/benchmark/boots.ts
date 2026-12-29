import { spawn } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { apiNodeArgs } from '../api-process.ts';
import { ApiClient } from '../api-client.ts';
import { runProof } from '../lifecycle.ts';
import { runLoad } from '../load-mix.ts';
import { run } from '../run.ts';
import { createStackConfig, migrateAndSeed, PROJECT, startStack, teardownStack, type StackConfig } from '../stack.ts';
import { markdownTable, median } from '../stats.ts';
import { ProveError } from '../wait.ts';
import { nodeArgs, ARMS, armsWithNodeFlags, interleavedPlan, type Arm } from './arms.ts';
import { isoNow, API_DIR, ApiChild, commandLineArgs, formatDecimal, loadavgOneMin, TimedClient, Jsonl, readingInMb, mb, PROBE } from './common.ts';
import { isJump, percentile, summary } from './statistics.ts';
import { variantOfMain } from './main-variant.ts';
import { waitForIdleMachine } from './machine.ts';

const REQUESTS = 1000;
const STEP = 50;
const VARIANT = resolve(import.meta.dirname, '.main-variant.ts');

const { values } = parseArgs({
  args: commandLineArgs(),
  options: {
    output: { type: 'string' },
    rounds: { type: 'string', default: '10' },
    arms: { type: 'string' },
    'with-measure': { type: 'boolean', default: false },
    'accept-processes': { type: 'boolean', default: false },
  },
});

interface Boot {
  readonly arm: string;
  readonly round: number;
  readonly time: string;
  readonly load: number;
  readonly idle: number;
  readonly after: number;
  readonly peak: number;
  readonly idleHeapUsed: number;
  readonly idleHeapTotal: number;
  readonly latencies: readonly number[];
  readonly jump: boolean;
}

async function measureMemory(output: string, index: number): Promise<string> {
  const file = resolve(output, `measure-${String(index)}.log`);
  const text = await new Promise<string>((done, fail) => {
    const child = spawn(process.execPath, ['prove/measure-memory.ts'], { cwd: API_DIR, env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let combined = '';
    child.stdout.on('data', (chunk: Buffer) => (combined += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (combined += chunk.toString('utf8')));
    child.once('error', fail);
    child.once('close', (code) => {
      done(`${combined}\n[bench] measure:memory exited with ${String(code)}\n`);
    });
  });
  writeFileSync(file, text);
  const line = text.split('\n').find((item) => item.startsWith('MEMORY_RESULT')) ?? 'MEMORY_RESULT missing';
  console.log(`[bench] measure:memory ${String(index)}: ${line} (output in ${file})`);
  return line;
}

async function measureBoot(config: StackConfig, arm: Arm, round: number, index: number, jsonl: Jsonl): Promise<Boot> {
  const time = isoNow();
  const load = loadavgOneMin();
  const base = { arm: arm.name, round, index, time, load };
  const api = new ApiChild(config, nodeArgs(arm, apiNodeArgs(false), PROBE, arm.order ? VARIANT : 'src/main.ts'));
  try {
    await api.waitHealthy(config, 500);
    const healthyAt = performance.now();
    if (arm.flow === 'wait-2s') await sleep(2000);
    const idle = await api.read(arm.flow !== 'early-load');
    jsonl.write({
      ...base,
      at: 'idle',
      gc: arm.flow !== 'early-load',
      readyMs: api.readyAt === undefined ? null : Math.round(api.readyAt - api.startedAt),
      readingAfterReadyMs: api.readyAt === undefined ? null : Math.round(performance.now() - api.readyAt),
      readingAfterHealthMs: Math.round(performance.now() - healthyAt),
      ...readingInMb(idle),
    });

    const client = new ApiClient(config.apiUrl);
    const me = await client.login(config.seedPassword);
    const workspace = me.workspaces[0];
    if (workspace === undefined) throw new ProveError('the seed user has no workspace');
    const target = await client.findTarget(workspace.id);
    let counted = -1;
    let types: string[] = [];
    let blockSince = performance.now();
    const timed = new TimedClient(client, async (request) => {
      counted += 1;
      if (counted === 0) return;
      types.push(request.type);
      if (counted % STEP !== 0) return;
      const reading = await api.read(false);
      const counts: Record<string, number> = {};
      for (const type of types) counts[type] = (counts[type] ?? 0) + 1;
      jsonl.write({ ...base, at: 'r', n: counted, blockMs: Math.round(performance.now() - blockSince), types: counts, ...readingInMb(reading) });
      types = [];
      blockSince = performance.now();
    });
    const start = performance.now();
    await runLoad(timed, target, REQUESTS, new Date().toISOString().slice(0, 10));
    const loadMs = Math.round(performance.now() - start);
    const withoutGc = await api.read(false);
    jsonl.write({ ...base, at: 'loaded-nogc', loadMs, ...readingInMb(withoutGc) });
    const after = await api.read(true);
    const latencies = timed.requests.slice(1).map((request) => request.ms);
    const boot: Boot = {
      arm: arm.name,
      round,
      time,
      load,
      idle: mb(idle.rss),
      after: mb(after.rss),
      peak: mb(after.peakRss),
      idleHeapUsed: mb(idle.heapUsed),
      idleHeapTotal: mb(idle.heapTotal),
      latencies,
      jump: isJump(mb(idle.rss), mb(after.rss)),
    };
    jsonl.write({ ...base, at: 'loaded', loadMs, jump: boot.jump, p50Ms: percentile(latencies, 50), p95Ms: percentile(latencies, 95), ...readingInMb(after) });
    console.log(`[boots] ${time.slice(11, 19)} ${arm.name} r${String(round)} #${String(index)} idle=${String(boot.idle)} after=${String(boot.after)} peak=${String(boot.peak)} loadavg=${String(load)}${boot.jump ? ' JUMP' : ''}`);
    return boot;
  } finally {
    await api.stop();
  }
}

function tables(boots: readonly Boot[], arms: readonly Arm[]): string {
  const triple = (numbers: readonly number[]): string => {
    const r = summary(numbers);
    return `${formatDecimal(r.median)} / ${formatDecimal(r.p90)} / ${formatDecimal(r.max)}`;
  };
  const perArm = arms.map((arm) => {
    const list = boots.filter((boot) => boot.arm === arm.name);
    if (list.length === 0) return [arm.name, arm.option, '0', '—', '—', '—', '—', '—', '—', '—'];
    const latencies = list.flatMap((boot) => boot.latencies);
    return [
      arm.name,
      arm.option,
      String(list.length),
      String(list.filter((boot) => boot.jump).length),
      triple(list.map((boot) => boot.idle)),
      triple(list.map((boot) => boot.after)),
      triple(list.map((boot) => boot.peak)),
      `${formatDecimal(median(list.map((boot) => boot.idleHeapUsed)))} / ${formatDecimal(median(list.map((boot) => boot.idleHeapTotal)))}`,
      `${formatDecimal(percentile(latencies, 50), 2)} / ${formatDecimal(percentile(latencies, 95), 2)}`,
      formatDecimal(median(list.map((boot) => boot.load)), 2),
    ];
  });
  const rounds = [...new Set(boots.map((boot) => boot.round))].map((round) => {
    const list = boots.filter((boot) => boot.round === round);
    return [String(round), list[0]?.time.slice(11, 19) ?? '', list.map((boot) => formatDecimal(boot.load, 2)).join(' · '), String(list.filter((boot) => boot.jump).length)];
  });
  return [
    'Per arm (MB; median / p90 / max; load latency in ms, p50 / p95 of all the arm requests; "idle" of early-load is without GC):',
    '',
    markdownTable(['Arm', 'Option', 'n', 'Jumps', 'Idle', 'After load', 'Peak', 'Heap used / total idle (median)', 'Latency p50 / p95', 'loadavg 1 min (median)'], perArm),
    '',
    'Per round (UTC time of the start and 1-minute loadavg at the start of each boot, in arm order):',
    '',
    markdownTable(['Round', 'Time (UTC)', 'loadavg per boot', 'Jumps'], rounds),
  ].join('\n');
}

await runProof('bench:boots', async (onCleanup) => {
  const output = values.output;
  if (output === undefined) throw new ProveError('missing --output <folder>');
  const options = { acceptProcesses: values['accept-processes'] };
  const results: string[] = [];

  if (values['with-measure']) {
    await waitForIdleMachine('measure:memory', [], options);
    for (const index of [1, 2]) results.push(await measureMemory(output, index));
  }

  const names = values.arms?.split(',') ?? ARMS.map((arm) => arm.name);
  const unknownArms = names.filter((name) => !ARMS.some((arm) => arm.name === name));
  if (unknownArms.length > 0) throw new ProveError(`unknown arm: ${unknownArms.join(', ')}`);
  const requestedArms = names.flatMap((name) => ARMS.filter((arm) => arm.name === name));
  const { stdout: v8Options } = await run(process.execPath, ['--v8-options'], { cwd: API_DIR });
  const { accepted, warnings } = armsWithNodeFlags(requestedArms, v8Options);
  for (const warning of warnings) console.log(`[boots] warning: ${warning}`);
  const plan = interleavedPlan(
    accepted.map((arm) => arm.name),
    Number(values.rounds),
  );

  if (accepted.some((arm) => arm.order)) {
    onCleanup(() => {
      rmSync(VARIANT, { force: true });
      return Promise.resolve();
    });
    writeFileSync(VARIANT, variantOfMain(readFileSync(resolve(API_DIR, 'src/main.ts'), 'utf8'), resolve(API_DIR, 'src')));
  }

  const machine = await waitForIdleMachine('boots', [PROJECT], options);
  const config = await createStackConfig();
  onCleanup(() => teardownStack(config));
  await startStack(config);
  await migrateAndSeed(config);

  const jsonl = new Jsonl(output, 'boots.jsonl');
  jsonl.write({ at: 'start', time: isoNow(), node: process.version, arms: accepted.map((arm) => arm.name), rounds: Number(values.rounds), warnings, machine });
  const boots: Boot[] = [];
  for (const scheduled of plan) {
    const arm = accepted.find((item) => item.name === scheduled.arm);
    if (arm === undefined) throw new ProveError(`arm ${scheduled.arm} outside the plan`);
    boots.push(await measureBoot(config, arm, scheduled.round, scheduled.index, jsonl));
  }
  jsonl.write({ at: 'end', time: isoNow(), load: loadavgOneMin() });

  const text = [
    `# bench:boots (${isoNow()})`,
    '',
    ...(results.length > 0 ? ['official measure:memory, twice in a row:', '', ...results.map((line) => `- ${line}`), ''] : []),
    ...(warnings.length > 0 ? [...warnings.map((warning) => `- warning: ${warning}`), ''] : []),
    tables(boots, accepted),
  ].join('\n');
  writeFileSync(resolve(output, 'boots.md'), `${text}\n`);
  console.log(text);
});
