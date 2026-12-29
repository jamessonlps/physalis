import type { DocRestoreOutcome } from '@physalis/contracts';
import type { DocVersionRefusal } from '@physalis/ui';

import type { RestoreDocVersionResult } from '../endpoints/doc-versions';
import { docVersionRefusalOf } from '../presenters/doc-versions';

export const RESTORE_POLL_MS = 1_000;
export const RESTORE_GIVE_UP_MS = 60_000;

export type DocVersionRestoreOutcome =
  | { kind: 'restored'; versionId: string | null; previousVersionId: string | null }
  | { kind: 'refused'; reason: DocVersionRefusal }
  | { kind: 'unchanged' }
  | { kind: 'still-restoring' }
  | { kind: 'failed'; traceId: string | null };

export interface RestoreDeps {
  restore: () => Promise<RestoreDocVersionResult>;
  readOutcome: (operationId: string) => Promise<DocRestoreOutcome>;
  wait: (ms: number) => Promise<void>;
  now: () => number;
}

function requestOutcome(result: RestoreDocVersionResult): DocVersionRestoreOutcome | { kind: 'queued'; operationId: string } {
  if (result.ok) return { kind: 'queued', operationId: result.operationId };
  switch (result.reason) {
    case 'doc_changed':
      return { kind: 'refused', reason: 'doc_changed' };
    case 'unchanged':
      return { kind: 'unchanged' };
    case 'not-found':
      return { kind: 'refused', reason: 'doc_not_found' };
    case 'failed':
      return { kind: 'failed', traceId: result.traceId };
  }
}

export async function followRestore(operationId: string, deps: Pick<RestoreDeps, 'readOutcome' | 'wait' | 'now'>): Promise<DocVersionRestoreOutcome> {
  const start = deps.now();
  for (;;) {
    const outcome = await deps.readOutcome(operationId).catch(() => null);
    if (outcome?.state === 'applied') return { kind: 'restored', versionId: outcome.versionId, previousVersionId: outcome.previousVersionId };
    if (outcome?.state === 'failed') return { kind: 'refused', reason: docVersionRefusalOf(outcome.errorCode) };
    if (deps.now() - start >= RESTORE_GIVE_UP_MS) return { kind: 'still-restoring' };
    await deps.wait(RESTORE_POLL_MS);
  }
}

export async function runRestore(deps: RestoreDeps): Promise<DocVersionRestoreOutcome> {
  const requested = requestOutcome(await deps.restore());
  if (requested.kind !== 'queued') return requested;
  return followRestore(requested.operationId, deps);
}

export function undoRequestOf(outcome: Extract<DocVersionRestoreOutcome, { kind: 'restored' }>): { versionId: string; baseVersionId: string } | null {
  if (outcome.versionId === null || outcome.previousVersionId === null) return null;
  return { versionId: outcome.previousVersionId, baseVersionId: outcome.versionId };
}

export function waitOrNudge(ms: number, subscribe: (listener: () => void) => () => void, setTimer: (callback: () => void, ms: number) => () => void): Promise<void> {
  return new Promise((resolve) => {
    const stops: (() => void)[] = [];
    const done = () => {
      for (const stop of stops.splice(0)) stop();
      resolve();
    };
    stops.push(subscribe(done), setTimer(done, ms));
  });
}
