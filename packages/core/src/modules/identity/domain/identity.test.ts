import { IdentityLoginInput, UserId } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { decideIdentityLogin, type IdentityFacts } from './identity.ts';

const LINKED = UserId.parse('019a0000-0000-7000-8000-000000000001');
const OWNER = UserId.parse('019a0000-0000-7000-8000-000000000002');

const FACTS: IdentityFacts = { linkedUserId: null, anyUser: true, emailVerified: true, emailOwner: { userId: OWNER, linked: false } };

describe('[core:identity-link-rule] who signs in with Google', () => {
  it('[core:identity-link-rule] 1. the linked sub gets in, even with another email, without verification or without email', () => {
    expect(decideIdentityLogin({ ...FACTS, linkedUserId: LINKED })).toEqual({ kind: 'enter', userId: LINKED });
    expect(decideIdentityLogin({ linkedUserId: LINKED, anyUser: true, emailVerified: false, emailOwner: null })).toEqual({ kind: 'enter', userId: LINKED });
    expect(decideIdentityLogin({ linkedUserId: LINKED, anyUser: false, emailVerified: false, emailOwner: null })).toEqual({ kind: 'enter', userId: LINKED });
  });

  it('[core:identity-link-rule] 2. with no user at all it is first_access_open, before looking at the email', () => {
    expect(decideIdentityLogin({ linkedUserId: null, anyUser: false, emailVerified: false, emailOwner: null })).toEqual({
      kind: 'refused',
      reason: 'first_access_open',
    });
    expect(decideIdentityLogin({ ...FACTS, anyUser: false })).toEqual({ kind: 'refused', reason: 'first_access_open' });
  });

  it('[core:identity-link-rule] 3. email_verified other than true is refused, even with the email of a user', () => {
    expect(decideIdentityLogin({ ...FACTS, emailVerified: false })).toEqual({ kind: 'refused', reason: 'email_not_verified' });
  });

  it('[core:identity-link-rule] 4. a confirmed email of a user without identity creates the link', () => {
    expect(decideIdentityLogin(FACTS)).toEqual({ kind: 'link', userId: OWNER });
  });

  it('[core:identity-link-rule] 5. an unknown email, null, or one of a user already linked to another sub is no_linked_account', () => {
    expect(decideIdentityLogin({ ...FACTS, emailOwner: null })).toEqual({ kind: 'refused', reason: 'no_linked_account' });
    expect(decideIdentityLogin({ ...FACTS, emailOwner: { userId: OWNER, linked: true } })).toEqual({ kind: 'refused', reason: 'no_linked_account' });
  });

  it('[core:identity-link-rule] the domain receives the email already normalized by the contract (IdentityLoginInput)', () => {
    const parsed = IdentityLoginInput.parse({ provider: 'google', subject: 'abc', email: '\tAna.Lima@Example.TEST  ', emailVerified: true });
    expect(parsed).toEqual({ provider: 'google', subject: 'abc', email: 'ana.lima@example.test', emailVerified: true });
    expect(IdentityLoginInput.parse({ provider: 'google', subject: 'abc', email: null, emailVerified: false }).email).toBeNull();
  });
});
