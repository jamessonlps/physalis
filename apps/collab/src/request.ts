import { SESSION_COOKIE_NAME } from '@physalis/contracts';

export const COLLAB_PATH = '/collab';
export const HEALTH_PATH = '/health';

export function pathnameOf(url: string): string {
  return new URL(url, 'http://collab.local').pathname;
}

export function sessionTokenFrom(cookieHeader: string | undefined): string | null {
  for (const pair of (cookieHeader ?? '').split(';')) {
    const separator = pair.indexOf('=');
    if (separator > 0 && pair.slice(0, separator).trim() === SESSION_COOKIE_NAME) {
      const token = pair.slice(separator + 1).trim();
      return token === '' ? null : token;
    }
  }
  return null;
}

export function originAllowed(origin: string | undefined, allowedOrigins: readonly string[]): boolean {
  return origin !== undefined && allowedOrigins.includes(origin);
}
