import { describe, expect, it } from 'vitest';
import { evaluateMachine, testProcesses } from './machine.ts';

const idle = { loads: [0.4, 1.2, 2.0], containers: [], processes: [], own: ['physalis-prove'] };

describe('[bench:idle-machine] idle machine check', () => {
  it('[bench:idle-machine] is only idle with the loadavg at or below 2.0 in all 3 readings, no outside container and no test process', () => {
    expect(evaluateMachine(idle)).toEqual({ idle: true, reasons: [], warnings: [] });
    expect(evaluateMachine({ ...idle, containers: ['physalis-prove-postgres-1', 'physalis-prove-lgtm-1'] }).idle).toBe(true);
    expect(evaluateMachine({ ...idle, processes: ['123 node prove/benchmark/boots.ts', '77 /usr/bin/vitesse --x', '5 /bin/tscope'] }).idle).toBe(true);
  });

  it('[bench:idle-machine] refuses with the reason as text: a high loadavg in any reading or too few readings', () => {
    const high = evaluateMachine({ ...idle, loads: [1.0, 2.01, 0.5] });
    expect(high.idle).toBe(false);
    expect(high.reasons).toEqual(['1-minute loadavg above 2.0: 1.00, 2.01, 0.50']);
    const few = evaluateMachine({ ...idle, loads: [0.1, 0.1] });
    expect(few.idle).toBe(false);
    expect(few.reasons[0]).toContain('only 2 loadavg readings');
    expect(evaluateMachine({ ...idle, loads: [0.1, Number.NaN, 0.1] }).idle).toBe(false);
  });

  it('[bench:idle-machine] refuses a physalis* container from outside the benchmark and from Testcontainers, naming each one', () => {
    const verdict = evaluateMachine({ ...idle, containers: ['physalis-prove-postgres-1', 'physalis-e2e-api-1', 'reaper-abc'] });
    expect(verdict.idle).toBe(false);
    expect(verdict.reasons).toEqual(['containers from outside the benchmark: physalis-e2e-api-1, reaper-abc']);
  });

  it('[bench:idle-machine] refuses a vitest, playwright, tsc, eslint, vite or storybook process; the option only downgrades it to a warning', () => {
    const lines = [
      '101 node /repo/node_modules/.bin/vitest run',
      '102 node /repo/apps/web/node_modules/.bin/../@playwright/test/cli.js test',
      '103 node /repo/node_modules/typescript/bin/tsc --project tsconfig.json',
      '104 node /repo/node_modules/.bin/eslint src',
      '105 node /repo/node_modules/vite/bin/vite.js preview',
      '106 node /repo/node_modules/.bin/storybook dev',
    ];
    expect(testProcesses(lines)).toEqual(lines);
    const playwright = [
      '201 node /repo/node_modules/.pnpm/@playwright+test@1.64.1/node_modules/@playwright/test/cli.js test',
      '202 /Users/x/Library/Caches/ms-playwright/chromium-1248/chrome-mac/Chromium.app/Contents/MacOS/Chromium --headless',
      '203 node /repo/node_modules/playwright-core/lib/server/x.js',
      '204 node /repo/node_modules/.pnpm/vitest@5.0.5/node_modules/vitest/vitest.mjs run',
      '205 node /repo/node_modules/.pnpm/typescript@5.9.3/node_modules/typescript/lib/tsc.js -b',
    ];
    expect(testProcesses(playwright)).toEqual(playwright);
    const verdict = evaluateMachine({ ...idle, processes: lines });
    expect(verdict.idle).toBe(false);
    expect(verdict.reasons[0]).toMatch(/^6 test, typecheck, lint or dev server processes/);
    const accepted = evaluateMachine({ ...idle, processes: lines }, { acceptProcesses: true });
    expect(accepted.idle).toBe(true);
    expect(accepted.warnings[0]).toMatch(/^accepted by option: 6 test, typecheck/);
    expect(evaluateMachine({ ...idle, loads: [3, 3, 3], processes: lines }, { acceptProcesses: true }).idle).toBe(false);
  });
});
