import { loadavg } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { run } from '../run.ts';
import { REPO_ROOT } from '../stack.ts';
import { ProveError } from '../wait.ts';

export const MAX_LOAD = 2.0;
export const LOAD_READINGS = 3;
export const READING_INTERVAL_MS = 10_000;
export const MAX_WAIT_MS = 10 * 60_000;
export const TEST_PROCESSES = ['vitest', 'playwright', 'tsc', 'eslint', 'vite', 'storybook'] as const;

const TEST_PROCESS = new RegExp(`(^|[\\s/@-])(${TEST_PROCESSES.join('|')})([\\s/.@:-]|$)`);

export interface MachineObservation {
  readonly loads: readonly number[];
  readonly containers: readonly string[];
  readonly processes: readonly string[];
  readonly own: readonly string[];
}

export interface MachineOptions {
  readonly acceptProcesses?: boolean;
}

export interface MachineVerdict {
  readonly idle: boolean;
  readonly reasons: readonly string[];
  readonly warnings: readonly string[];
}

export function testProcesses(lines: readonly string[]): string[] {
  return lines.filter((line) => TEST_PROCESS.test(line.replace(/^\s*\d+\s+/, ' ')));
}

export function evaluateMachine(observation: MachineObservation, options: MachineOptions = {}): MachineVerdict {
  const reasons: string[] = [];
  const warnings: string[] = [];
  if (observation.loads.length < LOAD_READINGS) {
    reasons.push(`only ${String(observation.loads.length)} loadavg readings, the minimum is ${String(LOAD_READINGS)}`);
  }
  const high = observation.loads.filter((load) => !(load <= MAX_LOAD));
  if (high.length > 0) {
    reasons.push(`1-minute loadavg above ${MAX_LOAD.toFixed(1)}: ${observation.loads.map((load) => load.toFixed(2)).join(', ')}`);
  }
  const foreign = observation.containers.filter((name) => !observation.own.some((prefix) => name.startsWith(prefix)));
  if (foreign.length > 0) reasons.push(`containers from outside the benchmark: ${foreign.join(', ')}`);
  const tests = testProcesses(observation.processes);
  if (tests.length > 0) {
    const text = `${String(tests.length)} test, typecheck, lint or dev server processes: ${tests.map((line) => line.slice(0, 120)).join(' | ')}`;
    if (options.acceptProcesses === true) warnings.push(`accepted by option: ${text}`);
    else reasons.push(text);
  }
  return { idle: reasons.length === 0, reasons, warnings };
}

async function lines(command: string, args: readonly string[]): Promise<string[]> {
  try {
    const { stdout } = await run(command, args, { cwd: REPO_ROOT, timeoutMs: 30_000 });
    return stdout.split('\n').filter((line) => line.trim() !== '');
  } catch {
    return [];
  }
}

export async function observeMachine(own: readonly string[]): Promise<MachineObservation> {
  const loads: number[] = [];
  for (let reading = 0; reading < LOAD_READINGS; reading += 1) {
    if (reading > 0) await sleep(READING_INTERVAL_MS);
    loads.push(loadavg()[0] ?? 0);
  }
  const names = [
    ...(await lines('docker', ['ps', '-a', '--filter', 'name=physalis', '--format', '{{.Names}}'])),
    ...(await lines('docker', ['ps', '-a', '--filter', 'label=org.testcontainers=true', '--format', '{{.Names}}'])),
  ];
  const processes = (await lines('pgrep', ['-fl', TEST_PROCESSES.join('|')])).filter((line) => !line.trim().startsWith(`${String(process.pid)} `));
  return { loads, containers: [...new Set(names)], processes, own };
}

export async function waitForIdleMachine(phase: string, own: readonly string[], options: MachineOptions = {}): Promise<MachineVerdict & { readonly loads: readonly number[] }> {
  const deadline = Date.now() + MAX_WAIT_MS;
  for (;;) {
    const observation = await observeMachine(own);
    const verdict = evaluateMachine(observation, options);
    const loads = observation.loads.map((load) => load.toFixed(2)).join(' / ');
    if (verdict.idle) {
      console.log(`[machine] ${phase}: idle (loadavg ${loads})${verdict.warnings.length > 0 ? `; ${verdict.warnings.join('; ')}` : ''}`);
      return { ...verdict, loads: observation.loads };
    }
    console.log(`[machine] ${phase}: not idle (loadavg ${loads}): ${verdict.reasons.join('; ')}`);
    if (Date.now() >= deadline) throw new ProveError(`the machine did not become idle within 10 minutes before "${phase}": ${verdict.reasons.join('; ')}`);
    await sleep(READING_INTERVAL_MS);
  }
}
