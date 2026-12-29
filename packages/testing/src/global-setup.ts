import type { TestProject } from 'vitest/node';
import { prepareTemplate } from './prepare-template.ts';
import './provided-context.ts';
import { startTestPostgres } from './test-postgres.ts';

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const postgres = await startTestPostgres({ prepare: prepareTemplate });
  project.provide('testPostgres', postgres.connection);
  return postgres.stop;
}
