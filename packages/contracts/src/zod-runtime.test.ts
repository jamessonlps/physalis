import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { configureZodRuntime, isBrowserRuntime } from './index.ts';

describe('[contracts:zod-no-jit-in-browser] the zod mode by environment', () => {
  it('[contracts:zod-no-jit-in-browser] in the browser (window and document), turns jitless on', () => {
    const apply = vi.fn();

    expect(configureZodRuntime({ window: {}, document: {} }, apply)).toBe(true);
    expect(apply).toHaveBeenCalledExactlyOnceWith({ jitless: true });
  });

  it.each([{}, { window: {} }, { document: {} }])('[contracts:zod-no-jit-in-browser] outside the browser (%o), does not touch zod', (scope) => {
    const apply = vi.fn();

    expect(isBrowserRuntime(scope)).toBe(false);
    expect(configureZodRuntime(scope, apply)).toBe(false);
    expect(apply).not.toHaveBeenCalled();
  });

  it('[contracts:zod-no-jit-in-browser] in Node, importing the contracts leaves zod JIT on (the API one)', () => {
    expect(z.config().jitless).not.toBe(true);
  });
});
