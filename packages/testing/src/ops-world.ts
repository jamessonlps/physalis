import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { startPostgresServer, type RunningPostgresServer, type ServerDatabase } from './postgres-server.ts';

const REPO_ROOT = join(import.meta.dirname, '..', '..', '..');

export interface OpsWorld {
  readonly server: RunningPostgresServer;
  readonly root: string;
  readonly folder: string;
  readonly workDir: string;
  readonly keyFile: string;
  newDir(name: string): Promise<string>;
  envFor(database: ServerDatabase, extra?: Record<string, string>): Record<string, string>;
  stop(): Promise<void>;
}

export async function startOpsWorld(label: string): Promise<OpsWorld> {
  const root = join(REPO_ROOT, '.evals', `ops-${label}-${randomUUID().slice(0, 8)}`);
  const folder = join(root, 'destination');
  const workDir = join(root, 'work');
  await mkdir(folder, { recursive: true });
  await mkdir(workDir, { recursive: true });
  const server = await startPostgresServer().catch(async (error: unknown) => {
    await rm(root, { recursive: true, force: true });
    throw error;
  });
  return {
    server,
    root,
    folder,
    workDir,
    keyFile: join(root, 'master-key'),
    envFor: (database, extra = {}) => ({
      DATABASE_URL: database.url,
      BACKUP_MASTER_KEY_FILE: join(root, 'master-key'),
      BACKUP_FOLDER: folder,
      OPS_WORK_DIR: workDir,
      OPS_PG_TOOLS: 'docker',
      OPS_PG_CONTAINER: server.containerId,
      ...extra,
    }),
    newDir: async (name) => {
      const dir = join(root, name);
      await mkdir(dir, { recursive: true });
      return dir;
    },
    stop: async () => {
      await server.stop();
      await rm(root, { recursive: true, force: true });
    },
  };
}

export interface LogEntry {
  readonly level: 'info' | 'warn' | 'error';
  readonly fields: Record<string, unknown>;
  readonly message: string;
}

export interface MemoryLog {
  readonly entries: LogEntry[];
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
  error(fields: Record<string, unknown>, message: string): void;
}

export function createMemoryLog(): MemoryLog {
  const entries: LogEntry[] = [];
  return {
    entries,
    info: (fields, message) => entries.push({ level: 'info', fields, message }),
    warn: (fields, message) => entries.push({ level: 'warn', fields, message }),
    error: (fields, message) => entries.push({ level: 'error', fields, message }),
  };
}
