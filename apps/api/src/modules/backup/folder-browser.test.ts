import { BACKUP_FOLDER_LIST_MAX, BackupFolderListing, ErrorResponse, UpdateBackupDestinationResponse, forbidden } from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, MCP_TOKEN_TEXT, ORIGIN, OTHER_WORKSPACE_ID, WORKSPACE_ID, createTestApp, jsonInit } from '../../../test-kit/fake-core.ts';
import { createBackupFolderBrowser } from './folder-browser.ts';
import { type BackupFolderBrowser } from '../../platform/deps.ts';

const BASE = `/workspaces/${WORKSPACE_ID}/backup`;
const FOLDERS = `${BASE}/folders`;
const KEY = { 'Idempotency-Key': 'folder-key-1' };
const LABEL = '/Users/person/Physalis/backups';

let sandbox: string;
let root: string;
let outside: string;

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'physalis-folders-'));
  root = join(sandbox, 'root');
  outside = join(sandbox, 'outside');
  await mkdir(join(root, 'Zeta'), { recursive: true });
  await mkdir(join(root, 'café', 'inside'), { recursive: true });
  await mkdir(join(root, 'beta', 'gama'), { recursive: true });
  await mkdir(join(root, '.hidden'), { recursive: true });
  await mkdir(join(root, 'unreadable'), { recursive: true });
  await mkdir(join(outside, 'secret'), { recursive: true });
  await writeFile(join(root, 'file.txt'), 'is not a folder');
  await writeFile(join(outside, 'master-key'), 'outside the root');
  await symlink(join(root, 'beta'), join(root, 'shortcut'));
  await symlink(outside, join(root, 'escapes'));
  await symlink(join(root, 'does-not-exist'), join(root, 'broken'));
  await chmod(join(root, 'unreadable'), 0o000);
});

afterAll(async () => {
  await chmod(join(root, 'unreadable'), 0o700);
  await rm(sandbox, { recursive: true, force: true });
});

function create(options: { core?: Partial<ApiCore>; browser?: BackupFolderBrowser | null } = {}) {
  const checkBackupAccess = vi.fn<ApiCore['checkBackupAccess']>(() => Promise.resolve());
  const updateBackupDestination = vi.fn<ApiCore['updateBackupDestination']>((_ctx, input) =>
    Promise.resolve({
      response: {
        destination: input.kind === 'folder' ? { kind: 'folder', path: input.path ?? '' } : { kind: 'folder', path: '' },
        validation: { status: 'pending', requestedAt: '2026-11-21T12:00:00.000Z', validatedAt: null, errorCode: null },
      },
      replayed: false,
    }),
  );
  const browser = options.browser === undefined ? createBackupFolderBrowser({ root, rootLabel: LABEL }) : options.browser;
  const test = createTestApp({
    core: { checkBackupAccess, updateBackupDestination, ...options.core },
    ...(browser === null ? {} : { backupFolders: browser }),
  });
  return { ...test, checkBackupAccess, updateBackupDestination };
}

async function listing(response: Response) {
  return BackupFolderListing.parse(await response.json());
}

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

const at = (path: string) => `${FOLDERS}?path=${encodeURIComponent(path)}`;
const put = (body: unknown) => ({ ...jsonInit(body, { ...BEARER, ...KEY }), method: 'PUT' });

describe('[api:backup-folder-routes] GET /workspaces/{workspaceId}/backup/folders', () => {
  it('[api:backup-folder-routes] lists only the folders of the root, without the hidden ones, in order, without cache; the link to a folder inside appears, the outside and the broken one do not', async () => {
    const { app, checkBackupAccess } = create();

    const response = await app.request(FOLDERS, { headers: BEARER });

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await listing(response)).toEqual({
      path: '',
      parent: null,
      entries: [
        { name: 'beta', path: 'beta' },
        { name: 'café', path: 'café' },
        { name: 'shortcut', path: 'shortcut' },
        { name: 'unreadable', path: 'unreadable' },
        { name: 'Zeta', path: 'Zeta' },
      ],
      truncated: false,
    });
    expect(checkBackupAccess).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') });
  });

  it('[api:backup-folder-routes] opens a subfolder, with the one above in parent, and a folder through the inside link', async () => {
    const { app } = create();

    expect(await listing(await app.request(at('beta'), { headers: BEARER }))).toEqual({ path: 'beta', parent: '', entries: [{ name: 'gama', path: 'beta/gama' }], truncated: false });
    expect(await listing(await app.request(at('café/inside'), { headers: BEARER }))).toEqual({ path: 'café/inside', parent: 'café', entries: [], truncated: false });
    expect((await listing(await app.request(at('shortcut'), { headers: BEARER }))).entries).toEqual([{ name: 'gama', path: 'shortcut/gama' }]);
  });

  it('[api:backup-folder-routes] the symbolic link outside the root does not open: 404 folder_not_found, like the folder that does not exist, the file and the broken link', async () => {
    const { app } = create();

    for (const path of ['escapes', 'escapes/secret', 'does-not-exist', 'beta/nothing', 'file.txt', 'broken']) {
      const response = await app.request(at(path), { headers: BEARER });
      expect(response.status, path).toBe(404);
      const error = await errorOf(response);
      expect(error.code).toBe('not_found');
      expect(error.details).toEqual({ issues: [{ path: ['query', 'path'], code: 'folder_not_found' }] });
      expect(JSON.stringify(error)).not.toContain(path);
    }
  });

  it('[api:backup-folder-routes] invalid path gives 422 on the query field, without reading the disk nor calling the core', async () => {
    const { app, checkBackupAccess } = create();

    for (const path of ['..', 'beta/..', '/beta', 'beta/', 'a\\b', 'x'.repeat(201)]) {
      const response = await app.request(at(path), { headers: BEARER });
      expect(response.status, path).toBe(422);
      expect((await errorOf(response)).details?.issues?.[0]?.path).toEqual(['query', 'path']);
    }
    expect(checkBackupAccess).not.toHaveBeenCalled();
  });

  it('[api:backup-folder-routes] without the mounted root (no browser, or the root folder disappeared) gives 503 folder_browser_unavailable', async () => {
    for (const browser of [null, createBackupFolderBrowser({ root: join(sandbox, 'not-mounted'), rootLabel: LABEL })]) {
      const { app } = create({ browser });
      const response = await app.request(FOLDERS, { headers: BEARER });
      expect(response.status).toBe(503);
      expect(await errorOf(response)).toMatchObject({ code: 'unavailable', details: { issues: [{ path: ['query', 'path'], code: 'folder_browser_unavailable' }] } });
    }
  });

  it('[api:backup-folder-routes] the folder that exists but cannot be read gives 409 folder_unreadable', async () => {
    const { app } = create();

    const response = await app.request(at('unreadable'), { headers: BEARER });

    expect(response.status).toBe(409);
    expect(await errorOf(response)).toMatchObject({ code: 'conflict', details: { issues: [{ path: ['query', 'path'], code: 'folder_unreadable' }] } });
  });

  it('[api:backup-folder-routes] above 500 folders, returns the first 500 in order and truncated', async () => {
    const big = await mkdtemp(join(sandbox, 'large-'));
    await Promise.all(Array.from({ length: BACKUP_FOLDER_LIST_MAX + 1 }, (_, index) => mkdir(join(big, `p${String(index).padStart(4, '0')}`))));
    const { app } = create({ browser: createBackupFolderBrowser({ root: big, rootLabel: LABEL }) });

    const result = await listing(await app.request(FOLDERS, { headers: BEARER }));

    expect(result.truncated).toBe(true);
    expect(result.entries).toHaveLength(BACKUP_FOLDER_LIST_MAX);
    expect(result.entries.at(-1)).toEqual({ name: 'p0499', path: 'p0499' });
  });

  it('[api:backup-folder-routes] the MCP token and the lack of session give 401; the agent (forbidden in the core) gives 403; the foreign workspace gives 404; nothing reads the disk', async () => {
    const forbiddenCore = create({ core: { checkBackupAccess: () => Promise.reject(new DomainFailure(forbidden())) } });
    const { app, checkBackupAccess } = create();

    expect((await app.request(FOLDERS, { headers: { Authorization: `Bearer ${MCP_TOKEN_TEXT}` } })).status).toBe(401);
    expect((await app.request(FOLDERS, { headers: { Origin: ORIGIN } })).status).toBe(401);
    expect((await forbiddenCore.app.request(FOLDERS, { headers: BEARER })).status).toBe(403);
    const foreign = await app.request(`/workspaces/${OTHER_WORKSPACE_ID}/backup/folders`, { headers: BEARER });
    expect(foreign.status).toBe(404);
    expect((await errorOf(foreign)).details).toEqual({ resource: 'workspace' });
    expect(checkBackupAccess).not.toHaveBeenCalled();
  });
});

describe('[api:backup-folder-routes] the path in the destination swap and in the overview', () => {
  it('[api:backup-folder-routes] with the mounted root, the folder that exists and the one that does not exist yet pass; the response carries path and rootLabel', async () => {
    const { app, updateBackupDestination } = create();

    for (const path of ['', 'beta/gama', 'shortcut', 'beta/new/deep', 'new']) {
      const response = await app.request(`${BASE}/destination`, put({ kind: 'folder', path }));
      expect(response.status, path).toBe(200);
      expect(UpdateBackupDestinationResponse.parse(await response.json()).destination).toEqual({ kind: 'folder', path, rootLabel: LABEL });
    }
    expect(updateBackupDestination).toHaveBeenCalledTimes(5);
  });

  it('[api:backup-folder-routes] the path that is a file, a broken link, a link outside or goes through a file gives 422 not_a_folder on body.path, without calling the core', async () => {
    const { app, updateBackupDestination } = create();

    for (const path of ['file.txt', 'file.txt/sub', 'broken', 'escapes', 'escapes/new']) {
      const response = await app.request(`${BASE}/destination`, put({ kind: 'folder', path }));
      expect(response.status, path).toBe(422);
      expect((await errorOf(response)).details).toEqual({ issues: [{ path: ['body', 'path'], code: 'not_a_folder' }] });
    }
    expect(updateBackupDestination).not.toHaveBeenCalled();
  });

  it('[api:backup-folder-routes] without the mounted root, the path is not checked on the disk and rootLabel comes out null', async () => {
    for (const browser of [null, createBackupFolderBrowser({ root: join(sandbox, 'not-mounted'), rootLabel: LABEL })]) {
      const { app } = create({ browser });
      const response = await app.request(`${BASE}/destination`, put({ kind: 'folder', path: 'any/one' }));
      expect(response.status).toBe(200);
      expect(UpdateBackupDestinationResponse.parse(await response.json()).destination).toEqual({
        kind: 'folder',
        path: 'any/one',
        rootLabel: browser === null ? null : LABEL,
      });
    }
  });

  it('[api:backup-folder-routes] in the destination swap, the permission comes before the disk: the agent (forbidden in the core) gives 403 without the root being read', async () => {
    const inspect = vi.fn<BackupFolderBrowser['inspect']>(() => Promise.resolve('not_folder'));
    const list = vi.fn<BackupFolderBrowser['list']>(() => Promise.reject(new Error('should not list')));
    const { app, updateBackupDestination } = create({
      core: { checkBackupAccess: () => Promise.reject(new DomainFailure(forbidden())) },
      browser: { rootLabel: LABEL, list, inspect },
    });

    const response = await app.request(`${BASE}/destination`, put({ kind: 'folder', path: 'file.txt' }));

    expect(response.status).toBe(403);
    expect(inspect).not.toHaveBeenCalled();
    expect(updateBackupDestination).not.toHaveBeenCalled();
  });

  it('[api:backup-folder-routes] the unexpected disk error in the destination swap becomes 500, without the path', async () => {
    const failing: BackupFolderBrowser = {
      rootLabel: LABEL,
      list: () => Promise.reject(new Error('EIO /secret')),
      inspect: () => Promise.reject(new Error('EIO /secret')),
    };
    const { app, logs } = create({ browser: failing });

    const response = await app.request(`${BASE}/destination`, put({ kind: 'folder', path: 'a' }));

    expect(response.status).toBe(500);
    expect(logs.text()).not.toContain('secret');
  });
});

describe('[api:backup-folder-order] the folder order', () => {
  it('[api:backup-folder-order] names with accents and capitals keep the order they had in Portuguese', async () => {
    const accented = await mkdtemp(join(tmpdir(), 'physalis-folder-order-'));
    const names = ['zebra', 'Örebro', 'orlop', 'ångström', 'Azure', 'étude', 'Eve', 'once'];
    for (const name of names) await mkdir(join(accented, name));
    try {
      const listed = await createBackupFolderBrowser({ root: accented, rootLabel: LABEL }).list('');
      const ordered = listed.entries.map((entry) => entry.name.normalize('NFC'));
      expect(ordered).toEqual(['ångström', 'Azure', 'étude', 'Eve', 'once', 'Örebro', 'orlop', 'zebra']);
      expect(ordered).toEqual([...names].sort((a, b) => a.localeCompare(b, 'pt-BR')));
    } finally {
      await rm(accented, { recursive: true, force: true });
    }
  });
});
