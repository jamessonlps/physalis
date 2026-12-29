import { m } from '@physalis/i18n';

import { isApiError } from '../core/errors';

export type ConnectionRefusal = 'invalid' | 'place-missing';

export function connectionRefusalOf(error: unknown): ConnectionRefusal | null {
  if (!isApiError(error)) return null;
  if (error.kind === 'not-found' && (error.resource === 'space' || error.resource === 'folder' || error.resource === 'list')) return 'place-missing';
  return error.kind === 'validation' ? 'invalid' : null;
}

const REFUSAL_TEXT: Record<ConnectionRefusal, string> = {
  invalid: m.connections.refusalInvalid,
  'place-missing': m.connections.refusalPlaceMissing,
};

export function connectionRefusalText(refusal: ConnectionRefusal): string {
  return REFUSAL_TEXT[refusal];
}
