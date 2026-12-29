import { describe, expect, it } from 'vitest';

import { dataModeFrom, isPathInScope, navigationFor } from './data-mode';

describe('data mode', () => {
  it('[web:data-mode] the API is the default source; VITE_DATA=mock chooses the simulated mode', () => {
    expect(dataModeFrom(undefined)).toBe('api');
    expect(dataModeFrom('')).toBe('api');
    expect(dataModeFrom('api')).toBe('api');
    expect(dataModeFrom('mock')).toBe('mock');
  });

  it('[web:data-mode] an unknown value in VITE_DATA is an error, without silently falling back to one of the sources', () => {
    expect(() => dataModeFrom('Mock')).toThrow('VITE_DATA accepts "api" or "mock"; got "Mock".');
    expect(() => dataModeFrom('simulated')).toThrow(/VITE_DATA/);
  });

  it('[web:data-mode] the "Sign out" item in the sidebar exists only in API mode', () => {
    expect(navigationFor('api')).toEqual({ signOut: true });
    expect(navigationFor('mock')).toEqual({ signOut: false });
  });

  it('[web:data-mode] in API mode only `/unexpected-error` is out of scope (the trailing slash is ignored, letter case matters); the rest is the router\'s job', () => {
    expect(isPathInScope('api', '/unexpected-error')).toBe(false);
    expect(isPathInScope('api', '/unexpected-error/')).toBe(false);
    for (const path of ['/', '/sign-in', '/search', '/lists/0b7a3f1e/board', '/settings/golden-set', '/archived', '/trash', '/Unexpected-error', '/unexpected-error/another', '/anything-at-all']) {
      expect(isPathInScope('api', path), path).toBe(true);
    }
  });

  it('[web:data-mode] in simulated mode every address still exists', () => {
    for (const path of ['/archived', '/docs', '/docs/doc-1', '/settings/tags', '/first-access', '/unexpected-error']) {
      expect(isPathInScope('mock', path), path).toBe(true);
    }
  });
});
