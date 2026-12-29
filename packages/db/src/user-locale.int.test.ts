import { createUser, expectPostgresRefusal, openTestDb, PG_ERROR, queryRows } from '@physalis/testing';
import { describe, expect, it } from 'vitest';

describe('[db:user-locale] the language of the user', () => {
  it('[db:user-locale] a new account without a language is born in en, pt-BR is accepted, and any other value is refused', async () => {
    const testDb = await openTestDb();
    try {
      const created = await createUser(testDb.db);

      expect(created.locale).toBe('en');
      expect((await createUser(testDb.db, { locale: 'pt-BR' })).locale).toBe('pt-BR');
      for (const locale of ['fr', 'pt', 'EN', '']) {
        await expectPostgresRefusal(queryRows(testDb.connectionString, `UPDATE users SET locale = $1 WHERE id = $2`, [locale, created.id]), {
          code: PG_ERROR.checkViolation,
          constraint: 'users_locale_check',
        });
      }
    } finally {
      await testDb.dispose();
    }
  });
});
