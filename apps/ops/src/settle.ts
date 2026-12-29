import type { BackupErrorCode } from '@physalis/contracts';
import type { FinishBackupRunInput } from '@physalis/core';
import { errorCodeOf } from './errors.ts';
import type { BackupArtifacts, BackupRunOutcome } from './outcome.ts';

export type Settled<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly errorCode: BackupErrorCode };

export async function settle<T>(work: () => Promise<T>): Promise<Settled<T>> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    return { ok: false, errorCode: errorCodeOf(error) };
  }
}

export function finishInputOf(settled: Settled<BackupArtifacts>): FinishBackupRunInput {
  if (!settled.ok) return { ok: false, errorCode: settled.errorCode };
  const { fileName, sizeBytes, sha256, details } = settled.value;
  return { ok: true, fileName, sizeBytes, sha256, details };
}

export function outcomeOf(settled: Settled<BackupArtifacts>): BackupRunOutcome {
  if (!settled.ok) return { status: 'failed', errorCode: settled.errorCode };
  return { status: 'ok', ...settled.value };
}
