import { existsSync, readFileSync } from 'node:fs';
import { createOpenApiDocument } from '../src/platform/openapi/document.ts';
import { checkOpenApi } from '../src/platform/openapi/file.ts';

const file = new URL('../openapi.json', import.meta.url);
const result = checkOpenApi(existsSync(file) ? readFileSync(file, 'utf8') : undefined, createOpenApiDocument());
if (result.ok) {
  console.log('apps/api/openapi.json matches the routes.');
} else {
  console.error(result.report);
  process.exitCode = 1;
}
