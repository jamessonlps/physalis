import { readFile } from 'node:fs/promises';
import { runtimeFile } from './runtime.ts';
import { assertRef } from './schema.ts';

try {
  const args = process.argv.slice(2).filter((arg) => arg !== '--');
  const [text, ref] = args;
  if (args.length !== 2 || !text) throw new Error('Usage: append -- "text" TASK-123');
  assertRef(ref);
  const endpoint: unknown = JSON.parse(await readFile(runtimeFile, 'utf8'));
  if (!endpoint || typeof endpoint !== 'object' || !('url' in endpoint) || !('token' in endpoint)
    || typeof endpoint.url !== 'string' || typeof endpoint.token !== 'string') {
    throw new Error('Invalid endpoint. Start the dev script.');
  }
  const response = await fetch(`${endpoint.url}/agent-append`, {
    method: 'POST',
    headers: { authorization: `Bearer ${endpoint.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, ref }),
    signal: AbortSignal.timeout(30_000),
  });
  const result = await response.text();
  if (!response.ok) throw new Error(`HTTP ${String(response.status)}: ${result}`);
  console.log(result);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
