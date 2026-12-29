import { API_NODE_FLAGS } from '../api-process.ts';

export type Flow = 'base' | 'wait-2s' | 'early-load';

export interface Arm {
  readonly name: string;
  readonly option: string;
  readonly flow: Flow;
  readonly flags: readonly string[];
  readonly order: boolean;
  readonly withoutFlags: readonly string[];
}

export const ARMS: readonly Arm[] = [
  { name: 'base', option: '(a) as is, with --memory-saver-mode', flow: 'base', flags: [], order: false, withoutFlags: [] },
  { name: 'wait-2s', option: '(b) 2 s wait, with --memory-saver-mode: (b)+(d)', flow: 'wait-2s', flags: [], order: false, withoutFlags: [] },
  { name: 'early-load', option: '(c) early load', flow: 'early-load', flags: [], order: false, withoutFlags: [] },
  { name: 'early-load+hgp30', option: '(d) --heap-growing-percent=30', flow: 'early-load', flags: ['--heap-growing-percent=30'], order: false, withoutFlags: [] },
  { name: 'early-load+hgp60', option: '(d) --heap-growing-percent=60', flow: 'early-load', flags: ['--heap-growing-percent=60'], order: false, withoutFlags: [] },
  { name: 'base+order', option: 'import order', flow: 'base', flags: [], order: true, withoutFlags: [] },
  { name: 'early-load+order', option: 'import order', flow: 'early-load', flags: [], order: true, withoutFlags: [] },
  { name: 'base-no-flag', option: 'latency of --max-semi-space-size', flow: 'base', flags: [], order: false, withoutFlags: ['--max-semi-space-size'] },
  { name: 'base-no-saver', option: 'the prove without --memory-saver-mode (before and after)', flow: 'base', flags: [], order: false, withoutFlags: ['--memory-saver-mode'] },
];

export const MIN_ROUNDS = 10;

export interface ScheduledBoot {
  readonly round: number;
  readonly arm: string;
  readonly index: number;
}

export function interleavedPlan(arms: readonly string[], rounds: number): ScheduledBoot[] {
  if (!Number.isInteger(rounds) || rounds < MIN_ROUNDS) throw new Error(`${String(rounds)} rounds: the minimum is ${String(MIN_ROUNDS)} boots per arm`);
  if (arms.length === 0) throw new Error('no arm to measure');
  const duplicates = arms.filter((name, index) => arms.indexOf(name) !== index);
  if (duplicates.length > 0) throw new Error(`duplicate arm: ${[...new Set(duplicates)].join(', ')}`);
  const plan: ScheduledBoot[] = [];
  for (let round = 1; round <= rounds; round += 1) {
    for (const arm of arms) plan.push({ round, arm, index: plan.length + 1 });
  }
  return plan;
}

function flagName(flag: string): string {
  return flag.split('=')[0] ?? flag;
}

export function nodeArgs(arm: Arm, proveArgs: readonly string[], probe: string, main: string): string[] {
  const entry = proveArgs[proveArgs.length - 1];
  if (entry === undefined || !entry.endsWith('main.ts')) throw new Error('the prove arguments do not end in main.ts');
  const hookIndex = proveArgs.indexOf('--import');
  if (hookIndex === -1) throw new Error('the prove arguments have no hook (--import)');
  const removed = new Set(arm.withoutFlags);
  const proveFlags = proveArgs.slice(0, hookIndex).filter((flag) => !removed.has(flagName(flag)));
  const alreadyHas = new Set(proveFlags.map(flagName));
  const extras = arm.flags.filter((flag) => !alreadyHas.has(flagName(flag)) && !removed.has(flagName(flag)));
  return [...proveFlags, ...extras, '--expose-gc', ...proveArgs.slice(hookIndex, -1), '--import', probe, main];
}

export const PROVE_FLAGS: readonly string[] = API_NODE_FLAGS;

export interface AcceptedArms {
  readonly accepted: readonly Arm[];
  readonly warnings: readonly string[];
}

export function armsWithNodeFlags(arms: readonly Arm[], v8Options: string): AcceptedArms {
  const listed = new Set([...v8Options.matchAll(/^\s*(--[a-z0-9-]+)/gm)].map((match) => match[1] ?? ''));
  const accepted: Arm[] = [];
  const warnings: string[] = [];
  for (const arm of arms) {
    const missing = arm.flags.map(flagName).filter((flag) => !listed.has(flag));
    if (missing.length === 0) accepted.push(arm);
    else warnings.push(`arm ${arm.name} dropped: Node does not list ${missing.join(', ')} in --v8-options`);
  }
  return { accepted, warnings };
}
