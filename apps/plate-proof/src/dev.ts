import { mkdir, writeFile, rm } from 'node:fs/promises';
import { startRuntime, runtimeFile } from './runtime.ts';

const runtime = await startRuntime();
try {
  await mkdir(new URL('.', runtimeFile), { recursive: true });
  await writeFile(runtimeFile, JSON.stringify({ url: runtime.url, token: runtime.token }), { mode: 0o600 });
  console.log(`Client: ${runtime.url}`);
  console.log('In-memory document. Stop with Ctrl+C.');
  await new Promise<void>((resolve) => {
    process.once('SIGINT', resolve);
    process.once('SIGTERM', resolve);
  });
} finally {
  await rm(runtimeFile, { force: true });
  await runtime.close();
}
