import { DOC_TASK_LINKS_MAX, HierarchyOutput, ItemReference, ItemReferencesOutput, TASK_DOC_LINKS_MAX } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { fetchDocReferences, fetchTaskDocs, REFERENCES_PAGE_SIZE } from '../endpoints/item-references';
import { hierarchyIndex } from '../mappers/hierarchy';
import { docTitlesOf, toReferenceRows } from '../mappers/item-references';
import {
  docLinkedToast,
  docLinkFailureOf,
  docLinkRefusalText,
  docUnlinkedToast,
  DOC_LINK_FAILED_TITLE,
  DOC_UNLINK_FAILED_TITLE,
} from '../presenters/item-references';
import { keysAffectedByDocLinkWrite, referenceKeys } from '../query-keys/item-references';
import { keysAffectedByTaskWrite, queryKeys } from '../query-keys/index';
import { linkDocToTask, linkTaskToDoc, MENTION_DEBOUNCE_MS, unlinkDocFromTask, unlinkTaskFromDoc } from './item-references';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const SPACE = '00000000-0000-4000-8000-0000000000a1';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const TODO = '00000000-0000-4000-8000-0000000000d1';
const DONE = '00000000-0000-4000-8000-0000000000d2';
const ME = '00000000-0000-4000-8000-0000000000f1';
const TASK = '00000000-0000-4000-8000-000000000101';
const TASK_2 = '00000000-0000-4000-8000-000000000102';
const DOC_A = '00000000-0000-4000-8000-0000000009a1';
const DOC_B = '00000000-0000-4000-8000-0000000009a2';
const LINK = '00000000-0000-4000-8000-000000000e01';

const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: SPACE,
      name: 'Personal',
      folders: [],
      lists: [
        {
          id: LIST,
          name: 'Tasks',
          openCount: 1,
          statuses: [
            { id: TODO, name: 'To do', color: 'gray', group: 'not_started', isDefault: true },
            { id: DONE, name: 'Done', color: 'green', group: 'closed', isDefault: true },
          ],
          docs: [],
        },
      ],
      docs: [],
    },
  ],
});
const CONTEXT = { hierarchy: HIERARCHY, index: hierarchyIndex(HIERARCHY) };

const docItem = (id: string, ref: string, title: string) => ({ kind: 'doc', id, ref, title, location: { kind: 'space', id: SPACE } });
const taskItem = { kind: 'task', id: TASK_2, ref: 'TASK-2', title: 'Buy paint', listId: LIST, statusId: DONE, statusGroup: 'closed' };

const REFERENCES = [
  { item: docItem(DOC_A, 'DOC-1', 'Renovation plan'), origins: ['linked', 'mentions'], linkId: LINK },
  { item: docItem(DOC_B, 'DOC-2', ''), origins: ['mentioned_by'], linkId: null },
  { item: taskItem, origins: ['mentions'], linkId: null },
];

interface Call {
  method: string;
  url: string;
  body: unknown;
}

function routedClient(answer: (method: string, url: string) => Response) {
  const calls: Call[] = [];
  const api = createApiClient({
    createKey: () => 'key',
    wait: () => Promise.resolve(),
    maxWriteAttempts: 1,
    fetch: (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
      return Promise.resolve(answer(method, url));
    },
  });
  return { api, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const apiError = (status: number, code: string, details: Record<string, unknown> = {}) => json(status, { error: { code, message: 'Error.', traceId: TRACE, details } });
const notFound = (resource: string) => apiError(404, 'not_found', { resource });
const refusal = (...codes: string[]) => apiError(422, 'validation', { issues: codes.map((code) => ({ path: ['docId'], code })) });
const archivedTask = apiError(422, 'validation', { issues: [{ path: ['taskId'], code: 'task_archived' }] });
const internal = apiError(500, 'internal');
const DOC_BODY = {
  id: DOC_A,
  ref: 'DOC-1',
  title: 'Plan',
  location: { kind: 'space', id: SPACE },
  excerpt: '',
  wordCount: 0,
  revision: 1,
  updatedAt: '2026-11-08T14:00:00.000Z',
  updatedByActorId: ME,
  agentEditors: [],
  contentMd: '',
  createdAt: '2026-11-01T10:00:00.000Z',
  createdByActorId: ME,
};
const TASK_BODY = {
  id: TASK_2,
  workspaceId: WS,
  ref: 'TASK-2',
  title: 'Buy paint',
  descriptionMd: '',
  listId: LIST,
  parentTaskId: null,
  statusId: TODO,
  taskType: 'task',
  priority: null,
  startDate: null,
  dueDate: null,
  assigneeActorId: null,
  estimateMinutes: null,
  position: 'a1',
  revision: 1,
  authorActorId: ME,
  updatedByActorId: ME,
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-08T14:00:00.000Z',
  archivedAt: null,
};
const created = { id: LINK, taskId: TASK_2, doc: docItem(DOC_A, 'DOC-1', 'Plan') };

describe('[web:task-docs-hooks] the docs of a task: the paged read, the titles and the rows', () => {
  it('[web:task-docs-hooks] reads a page by ref with the cursor and the page size, and validates it', async () => {
    const page = { itemId: TASK, items: REFERENCES, total: 3, nextCursor: 'c2' };
    const { api, calls } = routedClient(() => json(200, page));

    const first = await fetchTaskDocs(api, WS, 'TASK-7', null);
    await fetchTaskDocs(api, WS, 'TASK-7', 'c2');

    expect(first.nextCursor).toBe('c2');
    expect(calls.map((call) => call.url)).toEqual([
      `/api/workspaces/${WS}/tasks/TASK-7/docs?limit=${String(REFERENCES_PAGE_SIZE)}`,
      `/api/workspaces/${WS}/tasks/TASK-7/docs?cursor=c2&limit=${String(REFERENCES_PAGE_SIZE)}`,
    ]);
    const { api: broken } = routedClient(() => json(200, { items: [] }));
    await expect(fetchTaskDocs(broken, WS, 'TASK-7', null)).rejects.toBeInstanceOf(ApiError);
  });

  it('[web:task-docs-hooks] the rows keep the origins, the link id, the place and the status of a task', () => {
    const rows = toReferenceRows(REFERENCES.map((reference) => ItemReference.parse(reference)), CONTEXT);

    expect(rows.slice(0, 2)).toEqual([
      { kind: 'doc', ref: 'DOC-1', title: 'Renovation plan', location: 'Personal', origins: ['linked', 'mentions'], linkId: LINK },
      { kind: 'doc', ref: 'DOC-2', title: 'Untitled', location: 'Personal', origins: ['mentioned_by'], linkId: null },
    ]);
    const [, , last] = rows;
    expect(last).toMatchObject({ kind: 'task', ref: 'TASK-2', title: 'Buy paint', location: 'Personal › Tasks', origins: ['mentions'], linkId: null });
    expect(last?.status).toMatchObject({ id: DONE, group: 'closed' });
  });

  it('[web:task-docs-hooks] the known titles by ref come from the docs only, without the untitled ones', () => {
    const references = REFERENCES.map((reference) => ItemReference.parse(reference));
    expect(docTitlesOf(references)).toEqual({ 'DOC-1': 'Renovation plan' });
    expect(docTitlesOf([])).toEqual({});
  });

  it('[web:task-docs-hooks] the writes wait the typed delay and re-read the references and the tasks', () => {
    expect(MENTION_DEBOUNCE_MS).toBeGreaterThan(0);
    expect(referenceKeys.taskDocs(WS, 'TASK-7')).toEqual(['workspace', WS, 'references', 'task-docs', 'TASK-7']);
    expect(referenceKeys.docReferences(WS, 'DOC-1')).toEqual(['workspace', WS, 'references', 'doc', 'DOC-1']);
    expect(referenceKeys.mentionCandidates(WS, ' plan ', ['task', 'doc'])).toEqual(['workspace', WS, 'mention-candidates', 'plan', 'task,doc']);
    expect(keysAffectedByDocLinkWrite(WS)).toEqual([referenceKeys.all(WS), queryKeys.tasks(WS)]);
    expect(referenceKeys.all(WS).join('/')).not.toContain(queryKeys.docs(WS).join('/'));
    expect(keysAffectedByTaskWrite(WS)).toContainEqual(queryKeys.tasks(WS));
  });
});

describe('[web:task-docs-hooks] linking a doc to the open task', () => {
  it('[web:task-docs-hooks] finds the id of the doc by its ref and posts it under the task, with a key', async () => {
    const { api, calls } = routedClient((method, url) => (method === 'GET' && url.includes('/docs/DOC-1') ? json(200, DOC_BODY) : json(201, created)));

    expect(await linkDocToTask(api, WS, TASK_2, 'DOC-1')).toBe('ok');

    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ['GET', `/api/workspaces/${WS}/docs/DOC-1`],
      ['POST', `/api/workspaces/${WS}/tasks/${TASK_2}/docs`],
    ]);
    expect(calls[1]?.body).toEqual({ docId: DOC_A });
  });

  it('[web:task-docs-hooks] a doc that is gone (not found, archived or in the Trash) is "missing" and nothing is posted', async () => {
    const { api, calls } = routedClient(() => notFound('doc'));
    expect(await linkDocToTask(api, WS, TASK_2, 'DOC-1')).toBe('missing');
    expect(calls).toHaveLength(1);
  });

  it('[web:task-docs-hooks] each refusal of the server has its typed result', async () => {
    const answer = (reply: Response) => routedClient((method) => (method === 'GET' ? json(200, DOC_BODY) : reply)).api;

    expect(await linkDocToTask(answer(refusal('already_linked')), WS, TASK_2, 'DOC-1')).toBe('already-linked');
    expect(await linkDocToTask(answer(refusal('links_limit')), WS, TASK_2, 'DOC-1')).toBe('limit');
    expect(await linkDocToTask(answer(archivedTask), WS, TASK_2, 'DOC-1')).toBe('task-archived');
    expect(await linkDocToTask(answer(notFound('task')), WS, TASK_2, 'DOC-1')).toBe('missing');
    expect(await linkDocToTask(answer(refusal('other_code')), WS, TASK_2, 'DOC-1')).toBe('failed');
    expect(await linkDocToTask(answer(internal), WS, TASK_2, 'DOC-1')).toBe('failed');
  });

  it('[web:task-docs-hooks] a failure that is not an API error is "failed"', () => {
    expect(docLinkFailureOf(new Error('boom'))).toBe('failed');
  });

  it('[web:task-docs-hooks] unlinking deletes the link by id under the task', async () => {
    const { api, calls } = routedClient(() => json(200, { id: LINK }));
    expect(await unlinkDocFromTask(api, WS, TASK_2, LINK)).toBe('ok');
    expect(calls.map((call) => [call.method, call.url])).toEqual([['DELETE', `/api/workspaces/${WS}/tasks/${TASK_2}/docs/${LINK}`]]);
    expect(await unlinkDocFromTask(routedClient(() => notFound('task')).api, WS, TASK_2, LINK)).toBe('missing');
  });

  it('[web:task-docs-hooks] the toasts name the ref and the refusals use the limits of the contract', () => {
    expect(docLinkedToast('task', 'DOC-5')).toEqual({ title: 'Doc linked', description: 'DOC-5' });
    expect(docUnlinkedToast('task', 'DOC-5')).toEqual({ title: 'Doc unlinked', description: 'DOC-5' });
    expect(docLinkRefusalText('already-linked', 'task')).toBe('This doc is already linked to this task');
    expect(docLinkRefusalText('limit', 'task')).toBe(`This task already has ${String(TASK_DOC_LINKS_MAX)} linked docs`);
    expect(docLinkRefusalText('task-archived', 'task')).toBe('The task is archived');
    expect(docLinkRefusalText('missing', 'task')).toBe('The doc no longer exists');
    expect(DOC_LINK_FAILED_TITLE).not.toBe(DOC_UNLINK_FAILED_TITLE);
  });
});

describe('[web:doc-references-hooks] the references of a doc and the tasks linked from it', () => {
  it('[web:doc-references-hooks] reads the first page and the next ones by ref with the cursor, and validates them', async () => {
    const page = { itemId: DOC_A, items: REFERENCES, total: 120, nextCursor: 'c2' };
    const { api, calls } = routedClient(() => json(200, page));

    const first = await fetchDocReferences(api, WS, 'DOC-1', null);
    await fetchDocReferences(api, WS, 'DOC-1', 'c2');

    expect(first.total).toBe(120);
    expect(ItemReferencesOutput.safeParse(first).success).toBe(true);
    expect(calls.map((call) => call.url)).toEqual([
      `/api/workspaces/${WS}/docs/DOC-1/references?limit=${String(REFERENCES_PAGE_SIZE)}`,
      `/api/workspaces/${WS}/docs/DOC-1/references?cursor=c2&limit=${String(REFERENCES_PAGE_SIZE)}`,
    ]);
  });

  it('[web:doc-references-hooks] linking a task finds the two ids by ref and posts under the task', async () => {
    const { api, calls } = routedClient((method, url) => {
      if (method === 'POST') return json(201, created);
      return url.includes('/docs/') ? json(200, DOC_BODY) : json(200, TASK_BODY);
    });

    expect(await linkTaskToDoc(api, WS, 'DOC-1', 'TASK-2')).toBe('ok');

    const post = calls.find((call) => call.method === 'POST');
    expect(post?.url).toBe(`/api/workspaces/${WS}/tasks/${TASK_2}/docs`);
    expect(post?.body).toEqual({ docId: DOC_A });
  });

  it('[web:doc-references-hooks] an archived task, a task or a doc that is gone is "missing" and nothing is posted', async () => {
    const archived = routedClient((_method, url) => (url.includes('/docs/') ? json(200, DOC_BODY) : json(200, { ...TASK_BODY, archivedAt: '2026-11-09T10:00:00.000Z' })));
    expect(await linkTaskToDoc(archived.api, WS, 'DOC-1', 'TASK-2')).toBe('missing');
    const noDoc = routedClient((_method, url) => (url.includes('/docs/') ? notFound('doc') : json(200, TASK_BODY)));
    expect(await linkTaskToDoc(noDoc.api, WS, 'DOC-1', 'TASK-2')).toBe('missing');
    expect([...archived.calls, ...noDoc.calls].some((call) => call.method === 'POST')).toBe(false);
  });

  it('[web:doc-references-hooks] a refusal or a failure of the post comes back typed', async () => {
    const reply = (post: Response) => routedClient((method, url) => (method === 'POST' ? post : url.includes('/docs/') ? json(200, DOC_BODY) : json(200, TASK_BODY))).api;
    expect(await linkTaskToDoc(reply(refusal('links_limit')), WS, 'DOC-1', 'TASK-2')).toBe('limit');
    expect(await linkTaskToDoc(reply(refusal('already_linked')), WS, 'DOC-1', 'TASK-2')).toBe('already-linked');
    expect(await linkTaskToDoc(reply(internal), WS, 'DOC-1', 'TASK-2')).toBe('failed');
  });

  it('[web:doc-references-hooks] unlinking a task finds its id by ref and deletes the link under it', async () => {
    const { api, calls } = routedClient((method) => (method === 'DELETE' ? json(200, { id: LINK }) : json(200, TASK_BODY)));
    expect(await unlinkTaskFromDoc(api, WS, 'TASK-2', LINK)).toBe('ok');
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', url: `/api/workspaces/${WS}/tasks/${TASK_2}/docs/${LINK}` });
  });

  it('[web:doc-references-hooks] unlinking a task that is gone is "missing", and a failure is typed', async () => {
    expect(await unlinkTaskFromDoc(routedClient(() => notFound('task')).api, WS, 'TASK-2', LINK)).toBe('missing');
    const archived = routedClient(() => json(200, { ...TASK_BODY, archivedAt: '2026-11-09T10:00:00.000Z' }));
    expect(await unlinkTaskFromDoc(archived.api, WS, 'TASK-2', LINK)).toBe('missing');
    const failing = routedClient((method) => (method === 'DELETE' ? internal : json(200, TASK_BODY)));
    expect(await unlinkTaskFromDoc(failing.api, WS, 'TASK-2', LINK)).toBe('failed');
  });

  it('[web:doc-references-hooks] from the doc the refusals speak of the task, with the limit of tasks per doc', () => {
    expect(docLinkedToast('doc', 'TASK-2')).toEqual({ title: 'Task linked', description: 'TASK-2' });
    expect(docUnlinkedToast('doc', 'TASK-2')).toEqual({ title: 'Task unlinked', description: 'TASK-2' });
    expect(docLinkRefusalText('already-linked', 'doc')).toBe('This task is already linked to this doc');
    expect(docLinkRefusalText('limit', 'doc')).toBe(`This doc already has ${DOC_TASK_LINKS_MAX.toLocaleString('en')} linked tasks`);
    expect(docLinkRefusalText('missing', 'doc')).toBe('The task no longer exists');
  });
});
