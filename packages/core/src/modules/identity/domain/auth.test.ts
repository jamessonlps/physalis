import { SESSION_TOKEN_PATTERN } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import {
  DUMMY_PASSWORD_HASH,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  isSessionToken,
  parseNewPassword,
  SESSION_TTL_MS,
  sessionExpiry,
  verifyPassword,
} from './auth.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';

const PASSWORD = 'a-long-and-fictitious-password';

describe('password with scrypt', { timeout: 30_000 }, () => {
  it('the hash stores the version, the salt and the key, and never the password', async () => {
    const hash = await hashPassword(PASSWORD);

    expect(hash).toMatch(/^scrypt\$v1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{86}$/);
    expect(hash).not.toContain(PASSWORD);
  });

  it('the same password generates different hashes (random salt) and both accept it', async () => {
    const [first, second] = await Promise.all([hashPassword(PASSWORD), hashPassword(PASSWORD)]);

    expect(first).not.toBe(second);
    expect(await verifyPassword(PASSWORD, first)).toBe(true);
    expect(await verifyPassword(PASSWORD, second)).toBe(true);
  });

  it('a wrong, empty or similar password is denied', async () => {
    const hash = await hashPassword(PASSWORD);

    expect(await verifyPassword('another-long-fictitious-password', hash)).toBe(false);
    expect(await verifyPassword(`${PASSWORD} `, hash)).toBe(false);
    expect(await verifyPassword('', hash)).toBe(false);
  });

  it('equivalent forms of the same Unicode text give the same password (NFKC)', async () => {
    const hash = await hashPassword('café-latte-ﬁctionál');

    expect(await verifyPassword('cafe\u0301-latte-fictionál', hash)).toBe(true);
  });

  it('without a stored hash, or with a hash outside the format, denies any password, including the one of the dummy hash', async () => {
    expect(await verifyPassword(PASSWORD, null)).toBe(false);
    expect(await verifyPassword(PASSWORD, 'password-in-plain-text')).toBe(false);
    expect(await verifyPassword(PASSWORD, DUMMY_PASSWORD_HASH.replace('scrypt$v1', 'scrypt$v2'))).toBe(false);
    expect(await verifyPassword('fake-password-for-constant-time', DUMMY_PASSWORD_HASH)).toBe(true);
  });

  it('the dummy hash has the format and the parameters of a real hash', async () => {
    const real = await hashPassword(PASSWORD);

    const shape = (hash: string) => hash.split('$').map((part) => part.length);
    expect(shape(DUMMY_PASSWORD_HASH)).toEqual(shape(real));
  });

  it('without a stored hash it spends the cost of one scrypt, as with a real hash (the time does not reveal the email)', async () => {
    const hash = await hashPassword(PASSWORD);
    const timed = async (stored: string | null): Promise<number> => {
      const start = performance.now();
      await verifyPassword('wrong-password-any', stored);
      return performance.now() - start;
    };

    const known = await timed(hash);
    const unknown = await timed(null);
    const malformed = await timed('garbage');

    expect(known).toBeGreaterThan(10);
    expect(unknown).toBeGreaterThan(10);
    expect(malformed).toBeGreaterThan(10);
  });

  it('the new password must have 12 to 1024 characters, and the error points to password without echoing the value', () => {
    expect(parseNewPassword('twelve-chars')).toBe('twelve-chars');
    expect(parseNewPassword('x'.repeat(1024))).toHaveLength(1024);

    for (const invalid of ['short', 'x'.repeat(1025), 42]) {
      try {
        parseNewPassword(invalid);
        expect.unreachable('should decline');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainFailure);
        expect(error).toMatchObject({ error: { kind: 'validation', issues: [{ path: ['password'] }] } });
        expect(JSON.stringify(error)).not.toContain('short');
      }
    }
  });
});

describe('session token', () => {
  it('is 32 random bytes in base64url, without padding (43 characters)', () => {
    const token = generateSessionToken();

    expect(token).toMatch(SESSION_TOKEN_PATTERN);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
  });

  it('each token is different from the others', () => {
    const tokens = new Set(Array.from({ length: 200 }, () => generateSessionToken()));

    expect(tokens.size).toBe(200);
  });

  it('only the token format counts: wrong size, wrong alphabet and empty are refused', () => {
    expect(isSessionToken(generateSessionToken())).toBe(true);
    for (const invalid of ['', 'brief', 'a'.repeat(42), 'a'.repeat(44), `${'a'.repeat(42)}=`, `${'a'.repeat(42)}+`]) {
      expect(isSessionToken(invalid)).toBe(false);
    }
  });

  it('what goes to the database is the sha256 in hexadecimal, deterministic and different from the token', () => {
    const token = 'A'.repeat(43);

    const hash = hashSessionToken(token);

    expect(hash).toBe('0f007385b6f9d4b7eeb2748605afe1a984a0a3bfa3f014d09e2a784ce9e5cd1a');
    expect(hash).not.toContain(token);
    expect(hashSessionToken('B'.repeat(43))).not.toBe(hash);
  });

  it('the session lasts 30 days from the login', () => {
    const now = new Date('2026-11-06T12:00:00.000Z');

    expect(SESSION_TTL_MS).toBe(30 * 24 * 60 * 60 * 1000);
    expect(sessionExpiry(now).toISOString()).toBe('2026-12-06T12:00:00.000Z');
  });
});
