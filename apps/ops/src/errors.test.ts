import { BackupError } from '@physalis/backup';
import { describe, expect, it } from 'vitest';
import { ConfigError, errorCodeOf, fatalMessage, filterToolOutput } from './errors.ts';

const PASSWORD = 'random-password-9f3a';

describe('ops errors', () => {
  it('the backup error code is its own; any other error is internal, without the message', () => {
    expect(errorCodeOf(new BackupError('pg_dump_failed', 'detail'))).toBe('pg_dump_failed');
    expect(errorCodeOf(new BackupError('wrong_key'))).toBe('wrong_key');
    expect(errorCodeOf(new Error('postgres://u:p@h/db'))).toBe('internal');
    expect(errorCodeOf(new DOMException('canceled', 'AbortError'))).toBe('internal');
    expect(errorCodeOf('loose text')).toBe('internal');
  });

  it('[ops:output-filter] removes the password (also encoded), the connection URL and any URL from the error output of the tool', () => {
    const raw = [
      `pg_dump: error: connection to server failed: password authentication failed for user "physalis" (${PASSWORD})`,
      `conninfo: postgres://physalis:${encodeURIComponent('p@ss/word')}@db:5432/physalis?sslmode=require`,
      `hint: see https://www.postgresql.org/docs/ and ${encodeURIComponent('p@ss/word')}`,
    ].join('\n');

    const filtered = filterToolOutput(raw, [PASSWORD, 'p@ss/word', encodeURIComponent('p@ss/word')]);

    expect(filtered).not.toContain(PASSWORD);
    expect(filtered).not.toContain('postgres://');
    expect(filtered).not.toContain('p@ss');
    expect(filtered).not.toContain('postgresql.org');
    expect(filtered).toContain('password authentication failed for user "physalis" ([hidden])');
    expect(filtered).toContain('conninfo: [url]');
  });

  it('[ops:output-filter] keeps only the last lines, without empty lines or control characters, and at most 400 characters', () => {
    const lines = Array.from({ length: 10 }, (_, index) => `line ${String(index + 1)}\u001b[31m `).join('\n\n');

    expect(filterToolOutput(lines, [])).toBe('line 7 [31m | line 8 [31m | line 9 [31m | line 10 [31m');
    expect(filterToolOutput('x'.repeat(1000), [])).toHaveLength(400);
    expect(filterToolOutput('', [PASSWORD])).toBe('');
  });

  it('the fatal message is the one of the configuration or backup error (fixed text); for any other error, only the name', () => {
    expect(fatalMessage(new ConfigError('Invalid environment: DATABASE_URL (custom).'))).toBe('Invalid environment: DATABASE_URL (custom).');
    expect(fatalMessage(new BackupError('master_key_unreadable', 'the file does not exist'))).toBe('master key unreadable: the file does not exist');
    expect(fatalMessage(new TypeError('connect ECONNREFUSED postgres://u:password@h/db'))).toBe('Unexpected failure (TypeError).');
    expect(fatalMessage('text')).toBe('Unexpected failure (string).');
  });
});
