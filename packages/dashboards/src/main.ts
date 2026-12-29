import { resolve } from 'node:path';
import { generatedFiles } from './generate.ts';
import { syncGeneratedFiles } from './sync.ts';

const ROOT = resolve(import.meta.dirname, '../../../infra/observability/grafana');
const check = process.argv.includes('--check');
const { problems, count } = await syncGeneratedFiles(ROOT, generatedFiles(), { check });
if (problems.length > 0) {
  console.error(`The generated panels do not match the code (run pnpm run dashboards:generate):\n${problems.join('\n')}`);
  process.exitCode = 1;
} else {
  console.log(check ? `Panels and alerts checked (${String(count)} files).` : `Panels and alerts generated (${String(count)} files).`);
}
