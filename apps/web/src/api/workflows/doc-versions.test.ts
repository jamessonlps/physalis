import { DOC_OPERATION_ERRORS, DocVersionId, type DocRestoreOutcome } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';

import type { RestoreDocVersionResult } from '../endpoints/doc-versions';
import { queryKeys } from '../query-keys/index';
import { RESTORE_GIVE_UP_MS, RESTORE_POLL_MS, followRestore, runRestore, undoRequestOf, waitOrNudge } from './doc-versions';

const VERSION = DocVersionId.parse('019a0000-0000-7000-8000-000000009101');
const BASE = DocVersionId.parse('019a0000-0000-7000-8000-000000009102');

const pending: DocRestoreOutcome = { state: 'pending', errorCode: null, versionId: null, previousVersionId: null };

function scripted(outcomes: (DocRestoreOutcome | Error)[]) {
  let time = 0;
  const waits: number[] = [];
  return {
    waits,
    deps: {
      readOutcome: () => {
        const next = outcomes.shift() ?? pending;
        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
      },
      wait: (ms: number) => {
        waits.push(ms);
        time += ms;
        return Promise.resolve();
      },
      now: () => time,
    },
  };
}

describe('[web-api:doc-versions-client] the restore followed to the end', () => {
  it('[web-api:doc-versions-client] reads every second until applied; a failed read counts as pending', async () => {
    const { deps, waits } = scripted([pending, new Error('network'), { state: 'applied', errorCode: null, versionId: VERSION, previousVersionId: BASE }]);

    expect(await runRestore({ ...deps, restore: () => Promise.resolve({ ok: true, operationId: 'op' }) })).toEqual({ kind: 'restored', versionId: VERSION, previousVersionId: BASE });
    expect(waits).toEqual([RESTORE_POLL_MS, RESTORE_POLL_MS]);
  });

  it('[web-api:doc-versions-client] a failed operation becomes its refusal; after 60 s it is still restoring', async () => {
    expect(await followRestore('op', scripted([{ state: 'failed', errorCode: 'changed_after', versionId: null, previousVersionId: null }]).deps)).toEqual({ kind: 'refused', reason: 'changed_after' });
    const slow = scripted([]);
    expect(await followRestore('op', slow.deps)).toEqual({ kind: 'still-restoring' });
    expect(slow.waits).toHaveLength(RESTORE_GIVE_UP_MS / RESTORE_POLL_MS);
  });

  it('[web-api:doc-versions-client] every code of a failed operation becomes the refusal of the same name', async () => {
    for (const code of DOC_OPERATION_ERRORS) {
      const { deps } = scripted([{ state: 'failed', errorCode: code, versionId: null, previousVersionId: null }]);
      expect(await runRestore({ ...deps, restore: () => Promise.resolve({ ok: true, operationId: 'op' }) })).toEqual({ kind: 'refused', reason: code });
    }
  });

  it('[web-api:doc-versions-client] the keys of the history sit under the doc key, so the invalidation of the doc reaches them', () => {
    const doc = queryKeys.doc('ws', 'DOC-4');
    expect(queryKeys.docVersions('ws', 'DOC-4').slice(0, doc.length)).toEqual([...doc]);
    expect(queryKeys.docVersion('ws', 'DOC-4', 'v1', 'current')).toEqual([...doc, 'versions', 'v1', 'current']);
  });

  it('[web-api:doc-versions-client] the refusals of the request do not follow anything', async () => {
    const { deps, waits } = scripted([]);
    const refused = (result: RestoreDocVersionResult) => runRestore({ ...deps, restore: () => Promise.resolve(result) });

    expect(await refused({ ok: false, reason: 'doc_changed' })).toEqual({ kind: 'refused', reason: 'doc_changed' });
    expect(await refused({ ok: false, reason: 'unchanged' })).toEqual({ kind: 'unchanged' });
    expect(await refused({ ok: false, reason: 'not-found' })).toEqual({ kind: 'refused', reason: 'doc_not_found' });
    expect(await refused({ ok: false, reason: 'failed', traceId: 't' })).toEqual({ kind: 'failed', traceId: 't' });
    expect(waits).toEqual([]);
  });

  it('[web-api:doc-versions-client] the undo restores the version before, on top of the one created; nothing to undo without both', () => {
    expect(undoRequestOf({ kind: 'restored', versionId: VERSION, previousVersionId: BASE })).toEqual({ versionId: BASE, baseVersionId: VERSION });
    expect(undoRequestOf({ kind: 'restored', versionId: null, previousVersionId: BASE })).toBeNull();
    expect(undoRequestOf({ kind: 'restored', versionId: VERSION, previousVersionId: null })).toBeNull();
  });

  it('[web-api:doc-versions-client] the doc saved (the nudge) cuts the wait short: the outcome is read before the next second', async () => {
    const reads: number[] = [];
    let time = 0;
    const hooks: { nudge?: () => void } = {};
    const outcomes: DocRestoreOutcome[] = [pending, { state: 'applied', errorCode: null, versionId: VERSION, previousVersionId: BASE }];
    const follow = followRestore('op', {
      readOutcome: () => {
        reads.push(time);
        return Promise.resolve(outcomes.shift() ?? pending);
      },
      wait: (ms) =>
        waitOrNudge(
          ms,
          (listener) => {
            hooks.nudge = listener;
            return () => undefined;
          },
          () => () => undefined,
        ),
      now: () => time,
    });
    await Promise.resolve();
    await Promise.resolve();
    time = 300;
    hooks.nudge?.();
    expect(await follow).toEqual({ kind: 'restored', versionId: VERSION, previousVersionId: BASE });
    expect(reads).toEqual([0, 300]);
  });

  it('[web-api:doc-versions-client] the wait ends by the timer or by the nudge, and stops listening to both', async () => {
    const log: string[] = [];
    const hooks: { fire?: () => void; nudge?: () => void } = {};
    const subscribe = (listener: () => void) => {
      hooks.nudge = listener;
      return () => log.push('unsubscribed');
    };
    const setTimer = (callback: () => void, ms: number) => {
      log.push(`timer ${String(ms)}`);
      hooks.fire = callback;
      return () => log.push('cleared');
    };

    const byTimer = waitOrNudge(1000, subscribe, setTimer);
    hooks.fire?.();
    await byTimer;
    const byNudge = waitOrNudge(500, subscribe, setTimer);
    hooks.nudge?.();
    await byNudge;
    expect(log).toEqual(['timer 1000', 'unsubscribed', 'cleared', 'timer 500', 'unsubscribed', 'cleared']);
  });
});
