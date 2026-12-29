import { GetLatestImportOutput, type ImportNoteOutput } from '@physalis/contracts';

import type { RetryRequestResult } from '../endpoints/imports';

export const IMPORT_POLL_MS = 5000;

export function importRefetchMs(output: GetLatestImportOutput | undefined): number | false {
  return output?.job?.finishedAt === null ? IMPORT_POLL_MS : false;
}

export const IMPORT_POLL = {
  refetchIntervalInBackground: false,
  refetchOnWindowFocus: true,
  meta: { routeOnError: false },
} as const;

export const RETRY_POLL_MS = 1000;

export const RETRY_TIMEOUT_MS = 30_000;

export interface RetryDeps {
  readonly request: (target: { importId: string; noteId: string | null }) => Promise<RetryRequestResult>;
  readonly reread: () => Promise<GetLatestImportOutput>;
  readonly wait: (ms: number) => Promise<void>;
  readonly now: () => number;
  readonly pollMs?: number;
  readonly timeoutMs?: number;
}

interface Pending {
  readonly id: string;
  readonly attempts: number;
}

export async function retryAndWait(deps: RetryDeps, noteId: string | null): Promise<{ imported: readonly string[]; asked: number } | null> {
  const before = (await deps.reread()).job;
  if (before === null) return null;
  const failed = before.notes.filter((note) => note.status === 'failed' && (noteId === null || note.id === noteId));
  if (failed.length === 0) return { imported: [], asked: 0 };
  const pending: Pending[] = failed.map((note) => ({ id: note.id, attempts: note.attempts }));
  const requested = await deps.request({ importId: before.id, noteId });
  if (!requested.ok) return null;

  const pollMs = deps.pollMs ?? RETRY_POLL_MS;
  const deadline = deps.now() + (deps.timeoutMs ?? RETRY_TIMEOUT_MS);
  for (;;) {
    const job = (await deps.reread()).job;
    const notes = new Map<string, ImportNoteOutput>((job?.notes ?? []).map((note) => [note.id, note]));
    const processed = pending.every((item) => {
      const note = notes.get(item.id);
      return note === undefined || note.status === 'imported' || note.attempts > item.attempts;
    });
    if (processed || deps.now() >= deadline) {
      return { imported: pending.filter((item) => notes.get(item.id)?.status === 'imported').map((item) => item.id), asked: pending.length };
    }
    await deps.wait(pollMs);
  }
}
