import { BackupError } from '@physalis/backup';
import type { BackupErrorCode } from '@physalis/contracts';

export function errorCodeOf(error: unknown): BackupErrorCode {
  return error instanceof BackupError ? error.code : 'internal';
}

const MAX_OUTPUT_LINES = 4;
const MAX_OUTPUT_CHARS = 400;

export function filterToolOutput(raw: string, secrets: readonly string[]): string {
  let text = raw;
  for (const secret of secrets.filter(Boolean)) text = text.split(secret).join('[hidden]');
  text = text.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[url]');
  const lines = text
    .split('\n')
    .map((line) => line.replace(/\p{Cc}/gu, ' ').trim())
    .filter(Boolean);
  return lines.slice(-MAX_OUTPUT_LINES).join(' | ').slice(0, MAX_OUTPUT_CHARS);
}

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

export function fatalMessage(error: unknown): string {
  if (error instanceof ConfigError || error instanceof BackupError) return error.message;
  return `Unexpected failure (${error instanceof Error ? error.name : typeof error}).`;
}
