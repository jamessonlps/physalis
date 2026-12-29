import type {
  AuthSession,
  MeResponse,
} from '@physalis/contracts';

import type { IdentityRefusal } from './identity.ts';

export interface LoginResult {
  readonly session: AuthSession;
  readonly me: MeResponse;
}

export type IdentityLoginResult =
  | ({ readonly kind: 'ok' } & LoginResult)
  | { readonly kind: 'refused'; readonly reason: IdentityRefusal };

export interface SetPasswordOptions {
  readonly keepTokens?: boolean;
}
