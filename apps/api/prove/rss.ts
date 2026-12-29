import { run } from './run.ts';
import { ProveError } from './wait.ts';

export async function readRssBytes(pid: number): Promise<number> {
  const { stdout } = await run('ps', ['-o', 'rss=', '-p', String(pid)], { cwd: process.cwd() });
  const kib = Number.parseInt(stdout.trim(), 10);
  if (Number.isNaN(kib)) throw new ProveError(`could not read the RSS of process ${String(pid)}`);
  return kib * 1024;
}
