import { BackupError } from '@physalis/backup';
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { PgToolsConfig } from '../config.ts';
import { filterToolOutput } from '../errors.ts';

export interface PgConnection {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  readonly database: string;
}

export interface PgTools {
  dumpVersion(signal: AbortSignal): Promise<string>;
  dump(options: { readonly snapshot: string; readonly signal: AbortSignal }): AsyncGenerator<Buffer>;
  restore(options: { readonly inputPath: string; readonly signal: AbortSignal }): Promise<void>;
}

type Tool = 'pg_dump' | 'pg_restore';
type FailureCode = 'pg_dump_failed' | 'pg_restore_failed';

interface Invocation {
  readonly command: string;
  readonly args: readonly string[];
}

const STDERR_LIMIT = 4096;

function connectedInvocation(mode: PgToolsConfig, connection: PgConnection, tool: Tool, toolArgs: readonly string[]): Invocation {
  if (mode.kind === 'docker') {
    return {
      command: 'docker',
      args: ['exec', '-i', '-e', 'PGPASSWORD', mode.container, tool, '-h', '127.0.0.1', '-p', '5432', '-U', connection.user, '-d', connection.database, ...toolArgs],
    };
  }
  return { command: join(mode.binDir, tool), args: ['-h', connection.host, '-p', String(connection.port), '-U', connection.user, '-d', connection.database, ...toolArgs] };
}

function versionInvocation(mode: PgToolsConfig): Invocation {
  return mode.kind === 'docker' ? { command: 'docker', args: ['exec', '-i', mode.container, 'pg_dump', '--version'] } : { command: join(mode.binDir, 'pg_dump'), args: ['--version'] };
}

interface RunningTool {
  readonly stdout: Readable;
  readonly outcome: Promise<Error | undefined>;
  kill(): void;
}

function watch(child: ChildProcessByStdio<Writable | null, Readable, Readable>, failure: FailureCode, secrets: readonly string[], signal: AbortSignal): RunningTool {
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => {
    stderr = (stderr + chunk.toString('utf8')).slice(-STDERR_LIMIT);
  });
  const outcome = new Promise<Error | undefined>((resolve) => {
    child.once('error', (error) => {
      resolve(signal.aborted ? error : new BackupError(failure, 'the tool could not be run'));
    });
    child.once('close', (code) => {
      resolve(code === 0 ? undefined : new BackupError(failure, filterToolOutput(stderr, secrets)));
    });
  });
  return { stdout: child.stdout, outcome, kill: () => child.kill() };
}

export function createPgTools(mode: PgToolsConfig, connection: PgConnection): PgTools {
  const secrets = [connection.password, encodeURIComponent(connection.password)];
  const env = { ...process.env, PGPASSWORD: connection.password };
  const start = (invocation: Invocation, failure: FailureCode, signal: AbortSignal): RunningTool =>
    watch(spawn(invocation.command, [...invocation.args], { env, stdio: ['ignore', 'pipe', 'pipe'], signal }), failure, secrets, signal);

  return {
    dumpVersion: async (signal) => {
      const tool = start(versionInvocation(mode), 'pg_dump_failed', signal);
      let text = '';
      tool.stdout.on('data', (chunk: Buffer) => {
        text += chunk.toString('utf8');
      });
      const error = await tool.outcome;
      if (error !== undefined) throw error;
      return text.trim();
    },

    dump: async function* ({ snapshot, signal }) {
      const tool = start(connectedInvocation(mode, connection, 'pg_dump', ['-Fc', '--no-owner', '--no-privileges', '--snapshot', snapshot]), 'pg_dump_failed', signal);
      try {
        for await (const chunk of tool.stdout) yield Buffer.from(chunk);
        const error = await tool.outcome;
        if (error !== undefined) throw error;
      } finally {
        tool.kill();
      }
    },

    restore: async ({ inputPath, signal }) => {
      const invocation = connectedInvocation(mode, connection, 'pg_restore', ['--no-owner', '--no-privileges', '--exit-on-error']);
      const child = spawn(invocation.command, [...invocation.args], { env, stdio: ['pipe', 'pipe', 'pipe'], signal });
      const tool = watch(child, 'pg_restore_failed', secrets, signal);
      const fed = pipeline(createReadStream(inputPath), child.stdin).catch(() => undefined);
      tool.stdout.resume();
      const [, error] = await Promise.all([fed, tool.outcome]);
      if (error !== undefined) throw error;
    },
  };
}
