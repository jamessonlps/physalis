import { isApiError } from './errors';

export type ErrorRoute = '/sign-in' | '/state/session-expired' | '/state/server-unavailable';

export function routeForError(error: unknown, session: { known: boolean }): ErrorRoute | null {
  if (!isApiError(error)) return null;
  if (error.kind === 'unauthenticated') return session.known ? '/state/session-expired' : '/sign-in';
  if (error.kind === 'unavailable') return '/state/server-unavailable';
  return null;
}

export type RouteOnError = false | 'unauthenticated-only';

export function routeForQueryError(error: unknown, session: { known: boolean }, meta: Readonly<Record<string, unknown>> | undefined): ErrorRoute | null {
  const policy = meta?.['routeOnError'];
  if (policy === false) return null;
  const route = routeForError(error, session);
  if (policy === 'unauthenticated-only' && route === '/state/server-unavailable') return null;
  return route;
}

export function safeReturnPath(value: unknown): string | null {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return null;
  if (/^\/(sign-in|sign-out|state)(\/|\?|#|$)/.test(value)) return null;
  return value;
}
