import { z } from 'zod';

export function isBrowserRuntime(scope: object): boolean {
  return 'window' in scope && 'document' in scope;
}

export function configureZodRuntime(scope: object, apply: (config: { jitless: true }) => unknown = z.config): boolean {
  const jitless = isBrowserRuntime(scope);
  if (jitless) apply({ jitless: true });
  return jitless;
}

configureZodRuntime(globalThis);
