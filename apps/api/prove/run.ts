import { execFile } from 'node:child_process';
import { ProveError } from './wait.ts';

export interface RunResult {
  readonly stdout: string;
  readonly stderr: string;
}

export interface RunOptions {
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
}

const OUTPUT_TAIL_LINES = 15;

function tail(text: string): string {
  return text.trim().split('\n').slice(-OUTPUT_TAIL_LINES).join('\n');
}

export function run(command: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
  const label = [command, ...args.slice(0, 3)].join(' ');
  return new Promise((resolve, reject) => {
    execFile(
      command,
      [...args],
      { cwd: options.cwd, env: options.env ?? process.env, timeout: options.timeoutMs ?? 120_000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ stdout, stderr });
          return;
        }
        reject(new ProveError(`"${label}" failed: ${error.message.split('\n')[0] ?? ''}\n${tail(stderr === '' ? stdout : stderr)}`));
      },
    );
  });
}
