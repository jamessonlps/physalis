import { describe, expect, it } from 'vitest';
import { apiNodeArgs } from '../api-process.ts';
import { nodeArgs, ARMS, armsWithNodeFlags, interleavedPlan, type Arm } from './arms.ts';

function arm(name: string): Arm {
  const found = ARMS.find((item) => item.name === name);
  if (found === undefined) throw new Error(`no arm ${name}`);
  return found;
}

describe('[bench:interleaved-arms] interleaved boots', () => {
  it('[bench:interleaved-arms] N rounds give N boots per arm, in the order A, B, C... A, B, C...', () => {
    const plan = interleavedPlan(['a', 'b', 'c'], 10);
    expect(plan).toHaveLength(30);
    expect(plan.slice(0, 6).map((boot) => boot.arm)).toEqual(['a', 'b', 'c', 'a', 'b', 'c']);
    expect(plan.slice(0, 4).map((boot) => boot.round)).toEqual([1, 1, 1, 2]);
    expect(plan.map((boot) => boot.index)).toEqual(Array.from({ length: 30 }, (_unused, index) => index + 1));
    for (const name of ['a', 'b', 'c']) expect(plan.filter((boot) => boot.arm === name)).toHaveLength(10);
    expect(interleavedPlan(ARMS.map((item) => item.name), 12)).toHaveLength(ARMS.length * 12);
  });

  it('[bench:interleaved-arms] fewer than 10 rounds, a duplicate arm or no arm is rejected', () => {
    expect(() => interleavedPlan(['a', 'b'], 9)).toThrow('the minimum is 10');
    expect(() => interleavedPlan(['a', 'b'], 10.5)).toThrow('the minimum is 10');
    expect(() => interleavedPlan(['a', 'b', 'a'], 10)).toThrow('duplicate arm: a');
    expect(() => interleavedPlan([], 10)).toThrow('no arm');
  });
});

describe('[bench:arm-flags] Node arguments of each arm', () => {
  const proveArgs = apiNodeArgs(false);
  const probe = '/repo/apps/api/prove/benchmark/probe.ts';

  it('[bench:arm-flags] base: the prove arguments (the two flags) with --expose-gc and the probe before the entry point', () => {
    expect(nodeArgs(arm('base'), proveArgs, probe, 'src/main.ts')).toEqual([
      '--max-semi-space-size=8',
      '--memory-saver-mode',
      '--expose-gc',
      '--import',
      './scripts/register-instrumentation.ts',
      '--import',
      probe,
      'src/main.ts',
    ]);
  });

  it('[bench:arm-flags] the arm flag goes in once, without duplicating the prove ones; +order replaces the entry point', () => {
    const hgp = nodeArgs(arm('early-load+hgp30'), proveArgs, probe, 'src/main.ts');
    expect(hgp.slice(0, 4)).toEqual(['--max-semi-space-size=8', '--memory-saver-mode', '--heap-growing-percent=30', '--expose-gc']);
    const withSemi: Arm = { ...arm('base'), flags: ['--max-semi-space-size=16', '--memory-saver-mode', '--heap-growing-percent=30'] };
    const args = nodeArgs(withSemi, proveArgs, probe, 'src/main.ts');
    expect(args.filter((flag) => flag.startsWith('--max-semi-space-size'))).toEqual(['--max-semi-space-size=8']);
    expect(args.filter((flag) => flag === '--memory-saver-mode')).toHaveLength(1);
    expect(args.filter((flag) => flag === '--heap-growing-percent=30')).toHaveLength(1);
    expect(nodeArgs(arm('base+order'), proveArgs, probe, '/repo/variant.ts').at(-1)).toBe('/repo/variant.ts');
  });

  it('[bench:arm-flags] base-no-flag removes --max-semi-space-size and does not bring it back even through an arm flag', () => {
    const args = nodeArgs(arm('base-no-flag'), proveArgs, probe, 'src/main.ts');
    expect(args.some((flag) => flag.startsWith('--max-semi-space-size'))).toBe(false);
    expect(args.slice(0, 2)).toEqual(['--memory-saver-mode', '--expose-gc']);
    expect(nodeArgs({ ...arm('base-no-flag'), flags: ['--max-semi-space-size=4'] }, proveArgs, probe, 'src/main.ts').some((flag) => flag.startsWith('--max-semi'))).toBe(false);
  });

  it('[bench:no-saver-arm] base-no-saver removes only --memory-saver-mode from the prove and keeps the semi-space; wait-2s and early-load boot with both flags', () => {
    const withoutSaver = nodeArgs(arm('base-no-saver'), proveArgs, probe, 'src/main.ts');
    expect(withoutSaver).toEqual(['--max-semi-space-size=8', '--expose-gc', '--import', './scripts/register-instrumentation.ts', '--import', probe, 'src/main.ts']);
    expect(arm('base-no-saver').flow).toBe('base');
    const returned = nodeArgs({ ...arm('base-no-saver'), flags: ['--memory-saver-mode'] }, proveArgs, probe, 'src/main.ts');
    expect(returned.some((flag) => flag.startsWith('--memory-saver-mode'))).toBe(false);
    for (const name of ['wait-2s', 'early-load']) {
      const args = nodeArgs(arm(name), proveArgs, probe, 'src/main.ts');
      expect(args.slice(0, 3)).toEqual(['--max-semi-space-size=8', '--memory-saver-mode', '--expose-gc']);
    }
    expect(ARMS.map((item) => item.name)).not.toContain('early-load+saver');
  });

  it('[bench:arm-flags] prove arguments without a hook or without main.ts are rejected', () => {
    expect(() => nodeArgs(arm('base'), ['--x', 'src/main.ts'], probe, 'src/main.ts')).toThrow('hook');
    expect(() => nodeArgs(arm('base'), ['--import', 'x.ts'], probe, 'src/main.ts')).toThrow('main.ts');
  });

  it('[bench:arm-flags] a flag that Node does not list in --v8-options drops the arm with a warning', () => {
    const v8Options = [
      'Options:',
      '  --heap-growing-percent (specifies heap growing factor)',
      '        type: int  default: --heap-growing-percent=0',
      '  --max-semi-space-size (max size of a semi-space)',
    ].join('\n');
    const withSaver: Arm = { ...arm('early-load'), name: 'early-load+saver', flags: ['--memory-saver-mode'] };
    const { accepted, warnings } = armsWithNodeFlags([...ARMS, withSaver], v8Options);
    expect(accepted.map((item) => item.name)).not.toContain('early-load+saver');
    expect(accepted.map((item) => item.name)).toContain('early-load+hgp60');
    expect(accepted).toHaveLength(ARMS.length);
    expect(warnings).toEqual(['arm early-load+saver dropped: Node does not list --memory-saver-mode in --v8-options']);
  });
});
