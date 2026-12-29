import { writeFileSync } from 'node:fs';
import { createOpenApiDocument } from '../src/platform/openapi/document.ts';
import { renderOpenApi } from '../src/platform/openapi/file.ts';

writeFileSync(new URL('../openapi.json', import.meta.url), renderOpenApi(createOpenApiDocument()));
console.log('apps/api/openapi.json updated.');
