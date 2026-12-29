import { describe, expect, it } from 'vitest';
import { connectionStringFor, quoteIdentifier } from './connection.ts';

describe('quoteIdentifier', () => {
  it('wraps the name in double quotes', () => {
    expect(quoteIdentifier('test_abc')).toBe('"test_abc"');
  });

  it('doubles quotes inside the name, so it cannot escape the identifier', () => {
    expect(quoteIdentifier('x"; DROP DATABASE postgres; --')).toBe('"x""; DROP DATABASE postgres; --"');
  });
});

describe('connectionStringFor', () => {
  const connection = {
    host: '127.0.0.1',
    port: 49_152,
    user: 'physalis_test',
    password: 'p@ss:/word',
    adminDatabase: 'postgres',
    templateDatabase: 'physalis_template',
  };

  it('builds the URL of the requested database with user, password, host and port', () => {
    expect(connectionStringFor(connection, 'physalis_template')).toBe(
      'postgres://physalis_test:p%40ss%3A%2Fword@127.0.0.1:49152/physalis_template',
    );
  });

  it('encodes the database name in the URL', () => {
    expect(connectionStringFor(connection, 'database with space')).toContain('/database%20with%20space');
  });
});
