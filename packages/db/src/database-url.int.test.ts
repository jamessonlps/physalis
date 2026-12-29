import { describe, expect, it } from 'vitest';
import { DatabaseUrlError, readDatabaseUrl } from './database-url.ts';

describe('readDatabaseUrl', () => {
  it('returns the postgres:// URL from the environment', () => {
    const url = 'postgres://user:secret@127.0.0.1:5432/physalis';
    expect(readDatabaseUrl({ DATABASE_URL: url })).toBe(url);
  });

  it('accepts the postgresql:// scheme', () => {
    const url = 'postgresql://user:secret@127.0.0.1:5432/physalis';
    expect(readDatabaseUrl({ DATABASE_URL: url })).toBe(url);
  });

  it('refuses a missing or blank DATABASE_URL, pointing to .env.example', () => {
    for (const env of [{}, { DATABASE_URL: '' }, { DATABASE_URL: '   ' }]) {
      expect(() => readDatabaseUrl(env)).toThrow(DatabaseUrlError);
      expect(() => readDatabaseUrl(env)).toThrow(/\.env\.example/);
    }
  });

  it('refuses a value that is not a URL or is not a Postgres one, without repeating the password in the message', () => {
    for (const value of ['not-a-url-secret-123', 'mysql://user:secret-123@host/database', 'http://user:secret-123@host']) {
      let thrown: unknown;
      try {
        readDatabaseUrl({ DATABASE_URL: value });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(DatabaseUrlError);
      expect(thrown instanceof Error ? thrown.message : '').not.toContain('secret-123');
    }
  });
});
