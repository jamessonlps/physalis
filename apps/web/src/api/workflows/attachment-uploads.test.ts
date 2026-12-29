import type { Actor, Attachment } from '@physalis/ui';
import { describe, expect, it, vi } from 'vitest';

import {
  addToList,
  createUploadQueue,
  MAX_CONCURRENT_UPLOADS,
  mergeAttachments,
  removeFromList,
  uploadErrorText,
  type UploadEntry,
  type UploadQueueDeps,
} from './attachment-uploads';
import { UploadCancelledError, type UploadHooks } from './attachments';
import { ApiError, type ApiErrorInit } from '../core/errors';

interface Linked {
  readonly id: string;
}

const NETWORK = new ApiError({ kind: 'unavailable', status: null, traceId: null });

function apiError(init: Partial<ApiErrorInit> & Pick<ApiErrorInit, 'kind'>): ApiError {
  return new ApiError({ status: 500, traceId: null, ...init });
}

const withIssue = (code: string, resource?: ApiErrorInit['resource']) =>
  apiError({ kind: 'validation', status: 422, code: 'validation', issues: [{ path: ['fileId'], code }], resource: resource ?? null });

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error('failure');
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function file(name: string, size = 10, type = 'text/plain'): File {
  const created = new File(['x'], name, { type });
  Object.defineProperty(created, 'size', { value: size });
  return created;
}

interface UploadCall {
  readonly file: File;
  readonly hooks: UploadHooks;
  resolve: (id: string) => void;
  reject: (error: unknown) => void;
}

interface LinkCall {
  readonly fileId: string;
  resolve: (attachment: Linked) => void;
  reject: (error: unknown) => void;
}

function harness(overrides: Partial<UploadQueueDeps<Linked>> = {}) {
  const uploads: UploadCall[] = [];
  const links: LinkCall[] = [];
  const discarded: string[] = [];
  const findCalls: string[] = [];
  const linked: Linked[] = [];
  let ids = 0;
  const found: { current: Linked | null; error: unknown } = { current: null, error: null };
  const queue = createUploadQueue<Linked>({
    upload: (target, hooks) =>
      new Promise((resolve, reject) => {
        uploads.push({
          file: target,
          hooks,
          resolve: (id) => {
            resolve({ id });
          },
          reject: (error) => {
            reject(asError(error));
          },
        });
      }),
    link: (fileId) =>
      new Promise((resolve, reject) => {
        links.push({
          fileId,
          resolve: (attachment) => {
            resolve(attachment);
          },
          reject: (error) => {
            reject(asError(error));
          },
        });
      }),
    discard: (fileId) => {
      discarded.push(fileId);
      return Promise.resolve();
    },
    findLinked: (fileId) => {
      findCalls.push(fileId);
      return found.error === null ? Promise.resolve(found.current) : Promise.reject(asError(found.error));
    },
    onLinked: (attachment) => {
      linked.push(attachment);
    },
    newId: () => `local-${String((ids += 1))}`,
    ...overrides,
  });
  return { queue, uploads, links, discarded, findCalls, linked, found };
}

const entryOf = (queue: { getState: () => readonly UploadEntry[] }, name: string): UploadEntry | undefined => queue.getState().find((entry) => entry.file.name === name);

describe('[web-api:attachment-upload-queue] the owner’s upload queue', () => {
  it('[web-api:attachment-upload-queue] creates the entries in the order received, all uploading at 0%, and at most 3 go up at the same time', async () => {
    const { queue, uploads } = harness();

    queue.enqueue([file('a'), file('b'), file('c'), file('d'), file('e')]);

    expect(MAX_CONCURRENT_UPLOADS).toBe(3);
    expect(queue.getState().map((entry) => [entry.localId, entry.file.name, entry.status, entry.progress, entry.error, entry.fileId])).toEqual([
      ['local-1', 'a', 'uploading', 0, null, null],
      ['local-2', 'b', 'uploading', 0, null, null],
      ['local-3', 'c', 'uploading', 0, null, null],
      ['local-4', 'd', 'uploading', 0, null, null],
      ['local-5', 'e', 'uploading', 0, null, null],
    ]);
    expect(uploads.map((call) => call.file.name)).toEqual(['a', 'b', 'c']);

    uploads[0]?.resolve('file-a');
    await flush();

    expect(uploads.map((call) => call.file.name)).toEqual(['a', 'b', 'c', 'd']);
    expect(entryOf(queue, 'e')).toMatchObject({ status: 'uploading', progress: 0 });
  });

  it('[web-api:attachment-upload-queue] progress goes from 0 to 99 and becomes 100 only when the API responds; it uploads, links, calls onLinked, and the entry leaves', async () => {
    const { queue, uploads, links, linked } = harness();
    queue.enqueue([file('a')]);

    uploads[0]?.hooks.onProgress?.(40);
    expect(entryOf(queue, 'a')?.progress).toBe(40);
    uploads[0]?.hooks.onProgress?.(100);
    expect(entryOf(queue, 'a')?.progress).toBe(99);
    uploads[0]?.hooks.onProgress?.(-5);
    expect(entryOf(queue, 'a')?.progress).toBe(0);
    uploads[0]?.hooks.onProgress?.(70);

    uploads[0]?.resolve('file-a');
    await flush();

    expect(entryOf(queue, 'a')).toMatchObject({ status: 'uploading', progress: 100, fileId: 'file-a' });
    expect(links.map((call) => call.fileId)).toEqual(['file-a']);
    uploads[0]?.hooks.onProgress?.(10);
    expect(entryOf(queue, 'a')?.progress).toBe(100);
    expect(linked).toEqual([]);

    links[0]?.resolve({ id: 'attachment-a' });
    await flush();

    expect(linked).toEqual([{ id: 'attachment-a' }]);
    expect(queue.getState()).toEqual([]);
  });

  it('[web-api:attachment-upload-queue] a file that fails does not stop the others: the rest continues and the freed slot goes to the next in the queue', async () => {
    const { queue, uploads, links } = harness();
    queue.enqueue([file('a'), file('b'), file('c'), file('d')]);
    uploads[1]?.hooks.onProgress?.(30);

    uploads[1]?.reject(NETWORK);
    await flush();

    expect(entryOf(queue, 'b')).toMatchObject({ status: 'failed', progress: 30, fileId: null, error: 'The connection dropped during the upload.' });
    expect(uploads.map((call) => call.file.name)).toEqual(['a', 'b', 'c', 'd']);
    uploads[0]?.resolve('file-a');
    uploads[2]?.resolve('file-c');
    uploads[3]?.resolve('file-d');
    await flush();
    expect(links.map((call) => call.fileId)).toEqual(['file-a', 'file-c', 'file-d']);
    expect(queue.getState().filter((entry) => entry.status === 'failed').map((entry) => entry.file.name)).toEqual(['b']);
  });

  it('[web-api:attachment-upload-queue] the state is stable between reads with no change, changes with each change and notifies subscribers until they unsubscribe', () => {
    const { queue, uploads } = harness();
    const listener = vi.fn();
    const unsubscribe = queue.subscribe(listener);

    expect(queue.getState()).toBe(queue.getState());
    const empty = queue.getState();
    queue.retry('does-not-exist');
    queue.cancel('does-not-exist');
    expect(queue.getState()).toBe(empty);
    expect(listener).not.toHaveBeenCalled();

    queue.enqueue([file('a')]);
    const first = queue.getState();
    expect(first).not.toBe(empty);
    expect(queue.getState()).toBe(first);
    expect(listener).toHaveBeenCalledTimes(1);

    uploads[0]?.hooks.onProgress?.(20);
    expect(queue.getState()).not.toBe(first);
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    uploads[0]?.hooks.onProgress?.(30);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('[web-api:attachment-upload-queue] the dependency that throws right away also becomes the entry’s failure, without knocking down the queue', async () => {
    const { queue } = harness({
      upload: () => {
        throw new Error('the XHR did not even open');
      },
    });

    queue.enqueue([file('a'), file('b')]);
    await flush();

    expect(queue.getState().map((entry) => [entry.status, entry.error])).toEqual([
      ['failed', 'The upload failed.'],
      ['failed', 'The upload failed.'],
    ]);
  });
});

describe('[web-api:attachment-failure-by-file] the sentence for each failure', () => {
  it('[web-api:attachment-failure-by-file] uploadErrorText: network, 413, storage, size, archived, owner, session, limit and any other, never the server message', () => {
    const cases: [string, unknown, string][] = [
      ['network or deadline (no status)', NETWORK, 'The connection dropped during the upload.'],
      ['413', apiError({ kind: 'rejected', status: 413 }), 'The file is larger than 25 MB.'],
      ['payload_too_large without the status', apiError({ kind: 'rejected', status: 400, code: 'payload_too_large' }), 'The file is larger than 25 MB.'],
      ['storage_unavailable', apiError({ kind: 'unavailable', status: 503, code: 'storage_unavailable' }), "File storage isn't available right now."],
      ['length_mismatch', withIssue('length_mismatch'), "The file didn't arrive complete."],
      ['owner_archived', withIssue('owner_archived'), "The item was archived and doesn't accept attachments."],
      ['owner not found', apiError({ kind: 'not-found', status: 404, resource: 'task' }), 'The item no longer exists.'],
      ['no resource', apiError({ kind: 'not-found', status: 404 }), 'The item no longer exists.'],
      ['session', apiError({ kind: 'unauthenticated', status: 401 }), 'Your session expired. Sign in again and upload the file.'],
      ['request limit', apiError({ kind: 'rate-limited', status: 429 }), 'Too many uploads in a row. Wait a moment and try again.'],
      ['500', apiError({ kind: 'unavailable', status: 500 }), 'The upload failed.'],
      ['file the server does not have', apiError({ kind: 'not-found', status: 404, resource: 'file' }), 'The upload failed.'],
      ['validation of another field', withIssue('file_not_available'), 'The upload failed.'],
      ['error that is not from the API', new Error('internal stack with /tmp/contract.pdf'), 'The upload failed.'],
      ['any value', 'text', 'The upload failed.'],
    ];

    for (const [name, error, text] of cases) expect(uploadErrorText(error), name).toBe(text);
    const withServerMessage = new ApiError({ kind: 'rejected', status: 400, traceId: 'abc', cause: new Error('server message with contract.pdf') });
    expect(uploadErrorText(withServerMessage)).toBe('The upload failed.');
  });

  it('[web-api:attachment-failure-by-file] an upload failure leaves the entry failed without fileId, at the point where it stopped, with the sentence', async () => {
    const { queue, uploads, links } = harness();
    queue.enqueue([file('contract.pdf')]);
    uploads[0]?.hooks.onProgress?.(55);

    uploads[0]?.reject(apiError({ kind: 'unavailable', status: 503, code: 'storage_unavailable' }));
    await flush();

    expect(queue.getState()).toEqual([
      expect.objectContaining({ localId: 'local-1', status: 'failed', progress: 55, fileId: null, error: "File storage isn't available right now." }),
    ]);
    expect(links).toEqual([]);
  });

  it('[web-api:attachment-failure-by-file] a link failure leaves the entry failed with the fileId kept (the file is on the server) and at 100%', async () => {
    const { queue, uploads, links, linked } = harness();
    queue.enqueue([file('contract.pdf')]);
    uploads[0]?.resolve('file-1');
    await flush();

    links[0]?.reject(apiError({ kind: 'validation', status: 422, issues: [{ path: ['ownerId'], code: 'owner_archived' }] }));
    await flush();

    expect(queue.getState()).toEqual([
      expect.objectContaining({ status: 'failed', progress: 100, fileId: 'file-1', error: "The item was archived and doesn't accept attachments." }),
    ]);
    expect(linked).toEqual([]);
  });
});

describe('[web-api:attachment-retry] the "Try again" button', () => {
  it('[web-api:attachment-retry] without fileId, a new upload from scratch with the same file, and the queue slot is respected', async () => {
    const { queue, uploads, links, linked } = harness();
    const original = file('a');
    queue.enqueue([original]);
    uploads[0]?.hooks.onProgress?.(50);
    uploads[0]?.reject(NETWORK);
    await flush();

    queue.retry('local-1');

    expect(entryOf(queue, 'a')).toMatchObject({ status: 'uploading', progress: 0, error: null, fileId: null });
    expect(uploads).toHaveLength(2);
    expect(uploads[1]?.file).toBe(original);

    uploads[1]?.resolve('file-a');
    await flush();
    links[0]?.resolve({ id: 'attachment-a' });
    await flush();
    expect(linked).toEqual([{ id: 'attachment-a' }]);
    expect(queue.getState()).toEqual([]);
  });

  it('[web-api:attachment-retry] with fileId, it only links: it checks the link first, does not upload again, and the entry leaves on linking', async () => {
    const { queue, uploads, links, findCalls, linked } = harness();
    queue.enqueue([file('a')]);
    uploads[0]?.resolve('file-a');
    await flush();
    links[0]?.reject(NETWORK);
    await flush();
    expect(entryOf(queue, 'a')).toMatchObject({ status: 'failed', fileId: 'file-a' });

    queue.retry('local-1');
    expect(entryOf(queue, 'a')).toMatchObject({ status: 'uploading', progress: 100, error: null, fileId: 'file-a' });
    await flush();

    expect(findCalls).toEqual(['file-a']);
    expect(uploads).toHaveLength(1);
    expect(links.map((call) => call.fileId)).toEqual(['file-a', 'file-a']);
    links[1]?.resolve({ id: 'attachment-a' });
    await flush();
    expect(linked).toEqual([{ id: 'attachment-a' }]);
    expect(queue.getState()).toEqual([]);
  });

  it('[web-api:attachment-retry] a link that already exists (the first link’s response was lost) ends without linking again', async () => {
    const { queue, uploads, links, found, linked } = harness();
    queue.enqueue([file('a')]);
    uploads[0]?.resolve('file-a');
    await flush();
    links[0]?.reject(NETWORK);
    await flush();
    found.current = { id: 'attachment-a' };

    queue.retry('local-1');
    await flush();

    expect(linked).toEqual([{ id: 'attachment-a' }]);
    expect(links).toHaveLength(1);
    expect(queue.getState()).toEqual([]);
  });

  it('[web-api:attachment-retry] file_already_attached checks the link: found, the entry leaves; not found, it stays failed with the fileId', async () => {
    const { queue, uploads, links, found, findCalls, linked } = harness();
    queue.enqueue([file('a'), file('b')]);
    uploads[0]?.resolve('file-a');
    uploads[1]?.resolve('file-b');
    await flush();

    found.current = { id: 'attachment-a' };
    links[0]?.reject(withIssue('file_already_attached'));
    await flush();
    expect(linked).toEqual([{ id: 'attachment-a' }]);
    expect(entryOf(queue, 'a')).toBeUndefined();

    found.current = null;
    links[1]?.reject(withIssue('file_already_attached'));
    await flush();
    expect(findCalls).toEqual(['file-a', 'file-b']);
    expect(entryOf(queue, 'b')).toMatchObject({ status: 'failed', fileId: 'file-b', error: 'The upload failed.' });
  });

  it('[web-api:attachment-retry] file_not_available and file not found clear the fileId: the next retry uploads again', async () => {
    const { queue, uploads, links } = harness();
    queue.enqueue([file('a'), file('b')]);
    uploads[0]?.resolve('file-a');
    uploads[1]?.resolve('file-b');
    await flush();

    links[0]?.reject(withIssue('file_not_available'));
    links[1]?.reject(apiError({ kind: 'not-found', status: 404, resource: 'file' }));
    await flush();

    expect(queue.getState().map((entry) => [entry.file.name, entry.status, entry.fileId])).toEqual([
      ['a', 'failed', null],
      ['b', 'failed', null],
    ]);
    queue.retry('local-1');
    expect(uploads).toHaveLength(3);
    expect(uploads[2]?.file.name).toBe('a');
  });

  it('[web-api:attachment-retry] a link check that fails leaves the entry failed with the fileId, and the link is not tried', async () => {
    const { queue, uploads, links, found } = harness();
    queue.enqueue([file('a')]);
    uploads[0]?.resolve('file-a');
    await flush();
    links[0]?.reject(NETWORK);
    await flush();
    found.error = apiError({ kind: 'unauthenticated', status: 401 });

    queue.retry('local-1');
    await flush();

    expect(entryOf(queue, 'a')).toMatchObject({ status: 'failed', fileId: 'file-a', error: 'Your session expired. Sign in again and upload the file.' });
    expect(links).toHaveLength(1);
  });

  it('[web-api:attachment-retry] a link check that fails after file_already_attached also leaves the entry failed with the fileId', async () => {
    const { queue, uploads, links, found } = harness();
    queue.enqueue([file('a')]);
    uploads[0]?.resolve('file-a');
    await flush();
    found.error = NETWORK;

    links[0]?.reject(withIssue('file_already_attached'));
    await flush();

    expect(entryOf(queue, 'a')).toMatchObject({ status: 'failed', fileId: 'file-a', error: 'The connection dropped during the upload.' });
  });

  it('[web-api:attachment-retry] retry of an entry that is not failed (uploading, linking) or that does not exist does nothing', async () => {
    const { queue, uploads, links, findCalls } = harness();
    queue.enqueue([file('a'), file('b')]);
    uploads[1]?.resolve('file-b');
    await flush();
    const before = queue.getState();

    queue.retry('local-1');
    queue.retry('local-2');
    queue.retry('local-9');

    expect(queue.getState()).toBe(before);
    expect(uploads).toHaveLength(2);
    expect(links).toHaveLength(1);
    expect(findCalls).toEqual([]);
  });
});

describe('[web-api:attachment-cancel] the "Cancel" button', () => {
  it('[web-api:attachment-cancel] while uploading, aborts the XHR and the entry disappears without an error; the freed slot goes to the next', async () => {
    const { queue, uploads, discarded, linked } = harness();
    queue.enqueue([file('a'), file('b'), file('c'), file('d')]);
    const signal = uploads[0]?.hooks.signal;
    signal?.addEventListener('abort', () => {
      uploads[0]?.reject(new UploadCancelledError());
    });

    queue.cancel('local-1');

    expect(signal?.aborted).toBe(true);
    expect(entryOf(queue, 'a')).toBeUndefined();
    await flush();
    expect(queue.getState().map((entry) => [entry.file.name, entry.status, entry.error])).toEqual([
      ['b', 'uploading', null],
      ['c', 'uploading', null],
      ['d', 'uploading', null],
    ]);
    expect(uploads.map((call) => call.file.name)).toEqual(['a', 'b', 'c', 'd']);
    expect(discarded).toEqual([]);
    expect(linked).toEqual([]);
  });

  it('[web-api:attachment-cancel] an upload that had already finished when the request arrived is not left orphaned: the file is discarded and nothing is linked', async () => {
    const { queue, uploads, links, discarded } = harness();
    queue.enqueue([file('a')]);

    queue.cancel('local-1');
    uploads[0]?.resolve('file-a');
    await flush();

    expect(queue.getState()).toEqual([]);
    expect(discarded).toEqual(['file-a']);
    expect(links).toEqual([]);
  });

  it('[web-api:attachment-cancel] whoever waits for its turn leaves without ever having uploaded', () => {
    const { queue, uploads } = harness();
    queue.enqueue([file('a'), file('b'), file('c'), file('d')]);

    queue.cancel('local-4');

    expect(queue.getState().map((entry) => entry.file.name)).toEqual(['a', 'b', 'c']);
    expect(uploads.map((call) => call.file.name)).toEqual(['a', 'b', 'c']);
  });

  it('[web-api:attachment-cancel] in failed with fileId, the entry disappears and discard is called without waiting; its failure does not show', async () => {
    let rejectDiscard: (reason: Error) => void = () => undefined;
    const discard = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectDiscard = reject;
        }),
    );
    const { queue, uploads, links } = harness({ discard });
    queue.enqueue([file('a')]);
    uploads[0]?.resolve('file-a');
    await flush();
    links[0]?.reject(NETWORK);
    await flush();

    queue.cancel('local-1');

    expect(queue.getState()).toEqual([]);
    expect(discard).toHaveBeenCalledWith('file-a');
    rejectDiscard(NETWORK);
    await flush();
    expect(queue.getState()).toEqual([]);
  });

  it('[web-api:attachment-cancel] the discard failure that throws right away does not propagate either', async () => {
    const discard = vi.fn(() => {
      throw new Error('no network');
    });
    const { queue, uploads, links } = harness({ discard });
    queue.enqueue([file('a')]);
    uploads[0]?.resolve('file-a');
    await flush();
    links[0]?.reject(NETWORK);
    await flush();

    expect(() => {
      queue.cancel('local-1');
    }).not.toThrow();
    await flush();
    expect(discard).toHaveBeenCalledTimes(1);
    expect(queue.getState()).toEqual([]);
  });

  it('[web-api:attachment-cancel] in failed without fileId, it just disappears: nothing is discarded', async () => {
    const { queue, uploads, discarded } = harness();
    queue.enqueue([file('a')]);
    uploads[0]?.reject(NETWORK);
    await flush();

    queue.cancel('local-1');

    expect(queue.getState()).toEqual([]);
    expect(discarded).toEqual([]);
  });

  it('[web-api:attachment-cancel] in the linking phase the request is ignored and the attachment shows as ready', async () => {
    const { queue, uploads, links, discarded, linked } = harness();
    queue.enqueue([file('a')]);
    uploads[0]?.resolve('file-a');
    await flush();
    const before = queue.getState();

    queue.cancel('local-1');

    expect(queue.getState()).toBe(before);
    links[0]?.resolve({ id: 'attachment-a' });
    await flush();
    expect(linked).toEqual([{ id: 'attachment-a' }]);
    expect(discarded).toEqual([]);
    expect(queue.getState()).toEqual([]);
  });
});

describe('[web-api:owner-attachment-list] the owner’s list', () => {
  const AUTHOR: Actor = { id: 'actor-1', name: 'John Doe', kind: 'human', isCurrentUser: true };
  const NOW = '2026-11-19T12:00:00.000Z';
  const ready = (id: string): Attachment => ({
    id,
    name: `${id}.pdf`,
    mime: 'application/pdf',
    sizeBytes: 10,
    status: 'ready',
    progress: 100,
    error: null,
    uploadedBy: AUTHOR,
    at: '2026-11-18T12:00:00.000Z',
    previewUrl: '/p',
    downloadUrl: '/d',
  });
  const entry = (localId: string, overrides: Partial<UploadEntry> = {}): UploadEntry => ({
    localId,
    file: file(`${localId}.png`, 2048, 'image/png'),
    status: 'uploading',
    progress: 30,
    error: null,
    fileId: null,
    ...overrides,
  });

  it('[web-api:owner-attachment-list] mergeAttachments: the ready ones in the API order and then the local entries, with author, date and no addresses', () => {
    const merged = mergeAttachments(
      [ready('b'), ready('a')],
      [entry('x'), entry('y', { status: 'failed', progress: 55, error: 'The connection dropped during the upload.', fileId: 'f' })],
      AUTHOR,
      NOW,
    );

    expect(merged.map((item) => item.id)).toEqual(['b', 'a', 'x', 'y']);
    expect(merged[2]).toEqual({
      id: 'x',
      name: 'x.png',
      mime: 'image/png',
      sizeBytes: 2048,
      status: 'uploading',
      progress: 30,
      error: null,
      uploadedBy: AUTHOR,
      at: NOW,
      previewUrl: null,
      downloadUrl: null,
    });
    expect(merged[3]).toMatchObject({ status: 'failed', progress: 55, error: 'The connection dropped during the upload.' });
  });

  it('[web-api:owner-attachment-list] mergeAttachments does not repeat the id and gives application/octet-stream to a file without a type', () => {
    const untyped = entry('z', { file: file('no-type', 5, '') });

    const merged = mergeAttachments([ready('a'), ready('a')], [entry('a'), untyped], AUTHOR, NOW);

    expect(merged.map((item) => item.id)).toEqual(['a', 'z']);
    expect(merged[0]?.status).toBe('ready');
    expect(merged[1]).toMatchObject({ mime: 'application/octet-stream', name: 'no-type' });
    expect(mergeAttachments([], [], AUTHOR, NOW)).toEqual([]);
  });

  it('[web-api:owner-attachment-list] addToList puts it at the end without repeating the id (the newest wins), and removeFromList removes only the requested id, without changing the original list', () => {
    const list = [{ id: 'a', v: 1 }, { id: 'b', v: 1 }];

    expect(addToList(list, { id: 'c', v: 1 })).toEqual([{ id: 'a', v: 1 }, { id: 'b', v: 1 }, { id: 'c', v: 1 }]);
    expect(addToList(list, { id: 'a', v: 2 })).toEqual([{ id: 'b', v: 1 }, { id: 'a', v: 2 }]);
    expect(removeFromList(list, 'a')).toEqual([{ id: 'b', v: 1 }]);
    expect(removeFromList(list, 'does-not-exist')).toEqual(list);
    expect(list).toEqual([{ id: 'a', v: 1 }, { id: 'b', v: 1 }]);
  });
});
