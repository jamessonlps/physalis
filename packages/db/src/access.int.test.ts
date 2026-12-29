import { createHash, randomUUID } from 'node:crypto';
import { createUser, createUserIdentity, expectPostgresRefusal, openTestDb, PG_ERROR, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authThrottle } from './schema/index.ts';

let testDb: TestDb;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

const check = PG_ERROR.checkViolation;
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

describe('login identities', () => {
  it('[db:unique-identity] the same subject in the provider is refused, and so are two identities of the same provider for one user', async () => {
    const first = await createUserIdentity(testDb.db, { subject: 'google-subject-1', email: 'person@example.test' });
    const second = await createUser(testDb.db);

    await expectPostgresRefusal(createUserIdentity(testDb.db, { userId: second.id, subject: 'google-subject-1' }), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'user_identities_provider_subject_unique',
    });
    await expectPostgresRefusal(createUserIdentity(testDb.db, { userId: first.userId, subject: 'google-subject-2' }), {
      code: PG_ERROR.uniqueViolation,
      constraint: 'user_identities_user_provider_unique',
    });

    await expect(createUserIdentity(testDb.db, { userId: second.id, subject: 'google-subject-2' })).resolves.toMatchObject({
      provider: 'google',
      email: null,
      lastUsedAt: null,
    });
  });

  it('the subject must be 1 to 255 characters, the email follows the one in users, and the user must exist', async () => {
    await expectPostgresRefusal(createUserIdentity(testDb.db, { subject: '' }), { code: check, constraint: 'user_identities_subject_check' });
    await expectPostgresRefusal(createUserIdentity(testDb.db, { subject: 'x'.repeat(256) }), {
      code: check,
      constraint: 'user_identities_subject_check',
    });
    await expect(createUserIdentity(testDb.db, { subject: 'x'.repeat(255) })).resolves.toBeDefined();
    for (const email of ['Uppercase@Example.test', 'no-at-sign', 'with space@example.test']) {
      await expectPostgresRefusal(createUserIdentity(testDb.db, { email }), { code: check, constraint: 'user_identities_email_check' });
    }
    await expectPostgresRefusal(createUserIdentity(testDb.db, { userId: '01a1cfe1-0000-7000-8000-000000000000' }), {
      code: PG_ERROR.foreignKeyViolation,
      constraint: 'user_identities_user_fk',
    });
  });
});

describe('attempt limit', () => {
  const windowStart = new Date('2026-11-12T10:00:00Z');
  const attempt = (overrides: Partial<typeof authThrottle.$inferInsert> = {}) =>
    testDb.db.insert(authThrottle).values({ scope: 'login', keyHash: sha256(randomUUID()), failures: 1, windowStart, ...overrides });

  it('[db:auth-throttle] a repeated key in the scope, a hash that is not hex64 and a block before the window are refused', async () => {
    const keyHash = sha256('person@example.test');
    await attempt({ scope: 'login', keyHash });

    await expectPostgresRefusal(attempt({ scope: 'login', keyHash }), { code: PG_ERROR.uniqueViolation, constraint: 'auth_throttle_pkey' });
    await expect(attempt({ scope: 'password_change', keyHash })).resolves.toBeDefined();
    await expect(attempt({ scope: 'bootstrap', keyHash })).resolves.toBeDefined();

    for (const bad of ['person@example.test', sha256('x').toUpperCase(), sha256('x').slice(1), `${sha256('x')}0`, '']) {
      await expectPostgresRefusal(attempt({ keyHash: bad }), { code: check, constraint: 'auth_throttle_key_hash_check' });
    }

    const blocked = { code: check, constraint: 'auth_throttle_blocked_check' };
    await expectPostgresRefusal(attempt({ blockedUntil: new Date(windowStart.getTime() - 1000) }), blocked);
    await expectPostgresRefusal(attempt({ blockedUntil: windowStart }), blocked);
    await expect(attempt({ blockedUntil: new Date(windowStart.getTime() + 1000) })).resolves.toBeDefined();
  });

  it('the failures start at 1 and the scope is one of the three', async () => {
    await expectPostgresRefusal(attempt({ failures: 0 }), { code: check, constraint: 'auth_throttle_failures_check' });
    await expectPostgresRefusal(
      testDb.pool.query(`INSERT INTO auth_throttle (scope, key_hash, failures, window_start) VALUES ('signup', $1, 1, now())`, [sha256('y')]),
      { code: PG_ERROR.invalidTextRepresentation },
    );
  });
});
