import { it, expect, describe } from 'vitest';
import type { BackupFolderListing } from '@physalis/contracts';

import { ApiError } from '../core/errors';
import { FOLDER_BROWSER_TEXT, folderBrowserMessage } from '../presenters/backup-folder-browser';
import { createFolderBrowser, type LoadFolder } from './backup-folder-browser';

const listingOf = (path: string): BackupFolderListing => ({ path, parent: path === '' ? null : '', entries: [], truncated: false });

function controlledLoad() {
  const calls: { path: string; signal: AbortSignal; resolve: (listing: BackupFolderListing | null) => void; reject: (error: unknown) => void }[] = [];
  const load: LoadFolder = (path, signal) =>
    new Promise((resolve, reject) => {
      calls.push({ path, signal, resolve, reject });
    });
  return { load, calls };
}

const ignore = () => undefined;

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const folderError = (kind: 'not-found' | 'conflict' | 'unavailable', code: string, status: number) =>
  new ApiError({ kind, status, traceId: 'trace-1', issues: [{ path: ['query', 'path'], code }] });

describe('backup folder browser', () => {
  it('[web-api:backup-folder-race] the old response, which arrives late, does not overwrite the folder opened last', async () => {
    const { load, calls } = controlledLoad();
    const browser = createFolderBrowser(load, ignore);

    browser.browse('A');
    browser.browse('B');
    expect(browser.getState()).toEqual({ status: 'loading', path: 'B' });

    calls[1]?.resolve(listingOf('B'));
    await settle();
    calls[0]?.resolve(listingOf('A'));
    await settle();

    expect(browser.getState()).toEqual({ status: 'ready', listing: listingOf('B') });
  });

  it('[web-api:backup-folder-race] the old failure does not overwrite the newer folder either, and the previous request is cancelled', async () => {
    const { load, calls } = controlledLoad();
    const failures: unknown[] = [];
    const browser = createFolderBrowser(load, (error) => failures.push(error));

    browser.browse('A');
    browser.browse('B');
    expect(calls[0]?.signal.aborted).toBe(true);
    expect(calls[1]?.signal.aborted).toBe(false);

    calls[1]?.resolve(listingOf('B'));
    await settle();
    calls[0]?.reject(new ApiError({ kind: 'unauthenticated', status: 401, traceId: null }));
    await settle();

    expect(browser.getState()).toEqual({ status: 'ready', listing: listingOf('B') });
    expect(failures).toEqual([]);
  });

  it('[web-api:backup-folder-race] the reverse: the newer failure counts, and the old response that arrives late leaves it as it is', async () => {
    const { load, calls } = controlledLoad();
    const browser = createFolderBrowser(load, ignore);

    browser.browse('A');
    browser.browse('B');
    calls[1]?.reject(folderError('not-found', 'folder_not_found', 404));
    await settle();
    calls[0]?.resolve(listingOf('A'));
    await settle();

    expect(browser.getState()).toEqual({ status: 'error', path: 'B', message: FOLDER_BROWSER_TEXT.notFound });
  });

  it('[web-api:backup-folder-race] stopping cancels the request in progress, goes back to the stopped state and nothing arrives later; stopping while already stopped notifies no one', async () => {
    const { load, calls } = controlledLoad();
    const browser = createFolderBrowser(load, ignore);
    let notified = 0;
    browser.subscribe(() => {
      notified += 1;
    });

    browser.stop();
    expect(notified).toBe(0);

    browser.browse('A');
    browser.stop();
    calls[0]?.resolve(listingOf('A'));
    await settle();

    expect(calls[0]?.signal.aborted).toBe(true);
    expect(browser.getState()).toEqual({ status: 'idle' });
    expect(notified).toBe(2);
  });

  it('[web-api:backup-folders-client] without a mounted root (null) the dialog shows the "no root" text, without taking the person off the screen', async () => {
    const { load, calls } = controlledLoad();
    const failures: unknown[] = [];
    const browser = createFolderBrowser(load, (error) => failures.push(error));

    browser.browse('');
    calls[0]?.resolve(null);
    await settle();

    expect(browser.getState()).toEqual({ status: 'error', path: '', message: FOLDER_BROWSER_TEXT.noRoot });
    expect(failures).toEqual([]);
  });

  it('[web-api:backup-folders-client] each failure has its own sentence; network and 5xx stay in the dialog and only the 401 leaves the screen; a synchronous request failure becomes the dialog error', async () => {
    expect(folderBrowserMessage(folderError('conflict', 'folder_unreadable', 409))).toBe(FOLDER_BROWSER_TEXT.unreadable);
    expect(folderBrowserMessage(folderError('unavailable', 'other', 503))).toBe("Couldn't open the folder. Try again. Trace ID: trace-1");
    expect(folderBrowserMessage(new TypeError('x'))).toBe("Couldn't open the folder. Try again.");

    const { load, calls } = controlledLoad();
    const failures: unknown[] = [];
    const browser = createFolderBrowser(load, (error) => failures.push(error));
    browser.browse('A');
    const down = new ApiError({ kind: 'unavailable', status: null, traceId: null });
    calls[0]?.reject(down);
    await settle();
    expect(browser.getState().status).toBe('error');
    expect(failures).toEqual([]);

    browser.browse('B');
    const expired = new ApiError({ kind: 'unauthenticated', status: 401, traceId: null });
    calls[1]?.reject(expired);
    await settle();
    expect(failures).toEqual([expired]);

    const throwing = createFolderBrowser(() => {
      throw new Error('No active workspace.');
    }, ignore);
    throwing.browse('');
    await settle();
    expect(throwing.getState()).toEqual({ status: 'error', path: '', message: "Couldn't open the folder. Try again." });
  });

  it('[web-api:backup-folders-client] whoever listens is notified at each step and stops being notified on leaving', async () => {
    const { load, calls } = controlledLoad();
    const browser = createFolderBrowser(load, ignore);
    const seen: string[] = [];
    const unsubscribe = browser.subscribe(() => seen.push(browser.getState().status));

    browser.browse('');
    calls[0]?.resolve(listingOf(''));
    await settle();
    unsubscribe();
    browser.browse('A');

    expect(seen).toEqual(['loading', 'ready']);
  });
});
