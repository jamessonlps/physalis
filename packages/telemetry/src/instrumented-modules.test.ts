import { describe, expect, it } from 'vitest';
import { INSTRUMENTED_MODULES } from './instrumented-modules.ts';
import { createInstrumentations } from './start.ts';

function declaredModules(): string[] {
  const instrumentations = createInstrumentations();
  try {
    return instrumentations.flatMap((instrumentation) => instrumentation.getModuleDefinitions().map((definition) => definition.name));
  } finally {
    for (const instrumentation of instrumentations) instrumentation.disable();
  }
}

describe('[telemetry:instrumented-modules] INSTRUMENTED_MODULES', () => {
  it('includes every module that some instrumentation declares (a new instrumentation without an updated list fails)', () => {
    const declared = declaredModules();
    expect(declared.length).toBeGreaterThan(0);
    expect(declared.filter((name) => !INSTRUMENTED_MODULES.some((listed) => listed === name))).toEqual([]);
  });

  it('has no module that no instrumentation declares (the list does not become a loose copy)', () => {
    const declared = declaredModules();
    expect(INSTRUMENTED_MODULES.filter((listed) => !declared.includes(listed))).toEqual([]);
  });
});
