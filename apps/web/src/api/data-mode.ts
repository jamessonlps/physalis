export type DataMode = 'api' | 'mock';

export function dataModeFrom(value: string | undefined): DataMode {
  if (value === undefined || value === '' || value === 'api') return 'api';
  if (value === 'mock') return 'mock';
  throw new Error(`VITE_DATA accepts "api" or "mock"; got "${value}".`);
}

export interface NavigationScope {
  signOut: boolean;
}

export function navigationFor(mode: DataMode): NavigationScope {
  return { signOut: mode === 'api' };
}

const SIMULATION_ONLY_PATH = '/unexpected-error';

export function isPathInScope(mode: DataMode, pathname: string): boolean {
  return mode === 'mock' || pathname.replace(/\/+$/, '') !== SIMULATION_ONLY_PATH;
}
