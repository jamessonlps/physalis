import { notFound } from '@tanstack/react-router';

import { createApiClient } from '../api/core/client';
import { dataModeFrom, isPathInScope, navigationFor } from '../api/data-mode';
import { logFieldsOf } from '../api/core/errors';

export const DATA_MODE = dataModeFrom(import.meta.env.VITE_DATA);

export const NAVIGATION = navigationFor(DATA_MODE);

export const isSimulation = DATA_MODE === 'mock';

export const api = createApiClient({
  onError: (error, request) => {
    console.warn('API error', logFieldsOf(error, request.method));
  },
});

export function requireInScope(pathname: string) {
  if (!isPathInScope(DATA_MODE, pathname)) notFound({ throw: true });
}
