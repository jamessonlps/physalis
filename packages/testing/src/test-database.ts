import { inject } from 'vitest';
import { cloneDatabase, type CloneOptions, type TestDatabase } from './databases.ts';

export async function createTestDatabase(options: CloneOptions = {}): Promise<TestDatabase> {
  return cloneDatabase(inject('testPostgres'), options);
}
