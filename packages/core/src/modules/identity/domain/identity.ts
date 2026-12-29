import type { UserId } from '@physalis/contracts';

export type IdentityRefusal = 'first_access_open' | 'email_not_verified' | 'no_linked_account';

export interface IdentityFacts {
  readonly linkedUserId: UserId | null;
  readonly anyUser: boolean;
  readonly emailVerified: boolean;
  readonly emailOwner: { readonly userId: UserId; readonly linked: boolean } | null;
}

export type IdentityDecision =
  | { readonly kind: 'enter'; readonly userId: UserId }
  | { readonly kind: 'link'; readonly userId: UserId }
  | { readonly kind: 'refused'; readonly reason: IdentityRefusal };

export function decideIdentityLogin(facts: IdentityFacts): IdentityDecision {
  if (facts.linkedUserId !== null) return { kind: 'enter', userId: facts.linkedUserId };
  if (!facts.anyUser) return { kind: 'refused', reason: 'first_access_open' };
  if (!facts.emailVerified) return { kind: 'refused', reason: 'email_not_verified' };
  if (facts.emailOwner === null || facts.emailOwner.linked) return { kind: 'refused', reason: 'no_linked_account' };
  return { kind: 'link', userId: facts.emailOwner.userId };
}
