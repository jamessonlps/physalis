import {
  AI_POLICY_CHANGE_UNCONFIRMED,
  BRAIN_ABILITY_OFF,
  CHAT_EDIT_CHANGED_AFTER,
  ChatHierarchyOutput,
  ChatMessageOutput,
  ChatStructureAction,
  conflict,
  DEFAULT_BRAIN_ABILITIES,
  ErrorResponse,
  forbidden,
  notFound,
  validation,
} from '@physalis/contracts';
import { DomainFailure, messageOutputOf, type ApiCore, type FinishChatTurnInput, type StartedChatTurn } from '@physalis/core';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readSse } from '../../../test-kit/chat-kit.ts';
import { ACTOR_ID, BEARER, createTestApp, emptyAiConfig, MCP_TOKEN_TEXT, ORIGIN, USER, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';
import { installTracing } from '../../../test-kit/tracing.ts';
import { structureActionParts } from './stream.ts';
import { chatToolPort } from './tools.ts';

const tracing = installTracing();
afterAll(async () => {
  await tracing.dispose();
});
beforeEach(() => {
  tracing.reset();
});

const CONVERSATION_ID = randomUUID();
const MESSAGE_ID = randomUUID();
const ACTION_ID = randomUUID();
const SPACE_ID = '019a0000-0000-7000-8000-000000000a01';
const FOLDER_ID = '019a0000-0000-7000-8000-000000000a02';
const NOW = '2026-11-30T12:00:00.000Z';
const URL = `/workspaces/${WORKSPACE_ID}/chat/conversations/${CONVERSATION_ID}/messages/${MESSAGE_ID}/structure-actions/${ACTION_ID}/undo`;
const errorOf = async (response: Response) => ErrorResponse.parse(await response.json()).error;

const ACTION = ChatStructureAction.parse({
  actionId: ACTION_ID,
  action: 'create_folder',
  nodeKind: 'folder',
  nodeId: FOLDER_ID,
  ref: null,
  name: 'Construction',
  from: null,
  to: ['Home'],
  reordered: false,
  state: 'applied',
  nodeState: 'active',
});
const TREE = ChatHierarchyOutput.parse({ nodes: [{ kind: 'space', id: SPACE_ID, spaceId: SPACE_ID, name: 'Home', path: ['Home'] }], truncated: false });

const undo = (app: ReturnType<typeof createTestApp>['app'], headers: Record<string, string> = { ...BEARER, 'Idempotency-Key': 'key-1' }, url = URL) =>
  app.request(url, { method: 'POST', headers });

describe('[api:brain-structure-routes] the route that undoes a structure action of the Brain', () => {
  it('[api:brain-structure-routes] returns the undone action, passes the ids and the key to the core and marks the repeat', async () => {
    const undone = { action: { ...ACTION, state: 'undone', nodeState: 'archived' } } as const;
    const undoChatStructureAction = vi
      .fn<ApiCore['undoChatStructureAction']>()
      .mockResolvedValueOnce({ response: undone, replayed: false })
      .mockResolvedValueOnce({ response: undone, replayed: true });
    const { app } = createTestApp({ core: { undoChatStructureAction } });
    const first = await undo(app);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual(undone);
    expect(first.headers.get('Idempotency-Replayed')).toBeNull();
    expect(undoChatStructureAction.mock.calls[0]?.slice(1)).toEqual([CONVERSATION_ID, MESSAGE_ID, ACTION_ID, 'key-1']);
    expect(undoChatStructureAction.mock.calls[0]?.[0]).toMatchObject({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID });
    expect((await undo(app)).headers.get('Idempotency-Replayed')).toBe('true');
  });

  it('[api:brain-structure-routes] the codes: 401 without a session and with the MCP token, 403 for an agent, 404 for another person and for an action outside the answer, 422 for a later change, 409 for a reused key', async () => {
    const undoChatStructureAction = vi
      .fn<ApiCore['undoChatStructureAction']>()
      .mockRejectedValueOnce(new DomainFailure(forbidden()))
      .mockRejectedValueOnce(new DomainFailure(notFound('conversation')))
      .mockRejectedValueOnce(new DomainFailure(notFound('chat_message')))
      .mockRejectedValueOnce(new DomainFailure(validation([{ path: ['actionId'], code: CHAT_EDIT_CHANGED_AFTER }])))
      .mockRejectedValueOnce(new DomainFailure(conflict('idempotency')));
    const { app } = createTestApp({ core: { undoChatStructureAction } });
    expect((await undo(app, { Origin: ORIGIN, 'Idempotency-Key': 'k' })).status).toBe(401);
    expect((await undo(app, { Authorization: `Bearer ${MCP_TOKEN_TEXT}`, 'Idempotency-Key': 'k' })).status).toBe(401);
    expect((await undo(app, { ...BEARER })).status).toBe(422);
    expect((await undo(app, { ...BEARER, 'Idempotency-Key': 'k' }, URL.replace(ACTION_ID, 'not-a-uuid'))).status).toBe(422);
    expect(undoChatStructureAction).not.toHaveBeenCalled();
    expect((await undo(app)).status).toBe(403);
    const other = await undo(app);
    expect(other.status).toBe(404);
    expect((await errorOf(other)).details).toEqual({ resource: 'conversation' });
    const outside = await undo(app);
    expect((await errorOf(outside)).details).toEqual({ resource: 'chat_message' });
    const changed = await undo(app);
    expect(changed.status).toBe(422);
    expect((await errorOf(changed)).details).toEqual({ issues: [{ path: ['actionId'], code: CHAT_EDIT_CHANGED_AFTER }] });
    expect((await undo(app)).status).toBe(409);
  });
});

describe('[api:brain-structure-routes] the structure and tree ports', () => {
  const portFor = (core: Partial<ApiCore>, onStructureAction: (seq: number, action: ChatStructureAction) => void = () => undefined) =>
    chatToolPort({
      core: createTestApp({ core }).deps.core,
      context: { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID },
      hideLocalOnly: true,
      question: 'organize',
      userId: USER.id,
      here: null,
      conversationId: CONVERSATION_ID,
      answerId: MESSAGE_ID,
      onEdit: () => undefined,
      onDocAction: () => undefined,
      onStructureAction,
      onDocEdit: () => undefined,
    });
  const request = { action: 'create_folder', name: 'Construction', spaceId: SPACE_ID, parentFolderId: null } as const;

  it('[api:brain-structure-routes] structureAction asks the core with the answer, the order and the request, reports the card, and opens chat.tool with the action', async () => {
    const applyChatStructureAction = vi
      .fn<ApiCore['applyChatStructureAction']>()
      .mockResolvedValueOnce({ kind: 'applied', action: ACTION })
      .mockResolvedValueOnce({ kind: 'unchanged', name: 'Construction' });
    const seen: [number, ChatStructureAction][] = [];
    const port = portFor({ applyChatStructureAction }, (seq, action) => seen.push([seq, action]));
    expect(await port.structureAction(request, 3)).toEqual({ kind: 'applied', action: ACTION });
    expect(await port.structureAction(request, 4)).toEqual({ kind: 'unchanged', name: 'Construction' });
    expect(applyChatStructureAction.mock.calls[0]?.slice(1)).toEqual([{ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, seq: 3 }, request, { hideLocalOnly: true }]);
    expect(seen).toEqual([[3, ACTION]]);
    const spans = tracing.spans().filter((span) => span.name === 'chat.tool');
    expect(spans.map((span) => [span.attributes['chat.tool_name'], span.attributes['chat.result_count']])).toEqual([
      ['create_folder', 1],
      ['create_folder', 0],
    ]);
  });

  it('[api:brain-structure-routes] each refusal becomes the outcome of the tool, without reporting; any other failure rises', async () => {
    const cases: [DomainFailure, unknown][] = [
      [new DomainFailure(notFound('space')), { kind: 'not_found', resource: 'space' }],
      [new DomainFailure(notFound('folder')), { kind: 'not_found', resource: 'folder' }],
      [new DomainFailure(notFound('list')), { kind: 'not_found', resource: 'list' }],
      [new DomainFailure(notFound('doc')), { kind: 'not_found', resource: 'doc' }],
      [new DomainFailure(forbidden()), { kind: 'local_only' }],
      [new DomainFailure(forbidden(BRAIN_ABILITY_OFF)), { kind: 'ability_off' }],
      [new DomainFailure(validation([{ path: ['parentFolderId'], code: 'folder_cycle' }])), { kind: 'folder_cycle' }],
      [new DomainFailure(validation([{ path: ['parentFolderId'], code: 'folder_too_deep' }])), { kind: 'folder_too_deep' }],
      [new DomainFailure(validation([{ path: ['x'], code: 'other' }, { path: ['parentFolderId'], code: 'folder_outside_space' }])), { kind: 'folder_outside_space' }],
      [new DomainFailure(validation([{ path: ['aiPolicyChange'], code: AI_POLICY_CHANGE_UNCONFIRMED }])), { kind: 'policy_change' }],
      [new DomainFailure(conflict('order')), { kind: 'order' }],
    ];
    const seen: unknown[] = [];
    for (const [error, outcome] of cases) {
      expect(await portFor({ applyChatStructureAction: () => Promise.reject(error) }, (...args) => seen.push(args)).structureAction(request, 1)).toEqual(outcome);
    }
    expect(seen).toEqual([]);
    for (const error of [new DomainFailure(notFound('chat_message')), new DomainFailure(conflict('idempotency')), new DomainFailure(validation([{ path: ['x'], code: 'other' }])), new Error('database down')]) {
      await expect(portFor({ applyChatStructureAction: () => Promise.reject(error) }).structureAction(request, 1)).rejects.toBe(error);
    }
  });

  it('[api:brain-structure-routes] the group turned off is ability_off in the writes of before too (task edit, attach, doc edit, doc actions)', async () => {
    const off = () => Promise.reject(new DomainFailure(forbidden(BRAIN_ABILITY_OFF)));
    const port = portFor({ applyChatTaskEdit: off, applyChatTaskAttach: off, applyChatDocEdit: off, applyChatDocAction: off });
    expect(await port.updateTask({ ref: 'TASK-1', expectedRevision: 1, changes: { title: 'Bread' } }, 1)).toEqual({ kind: 'ability_off' });
    expect(await port.attachFile({ ref: 'TASK-1', fileRef: 'FILE-1' }, 2)).toEqual({ kind: 'ability_off' });
    expect(await port.editDoc({ ref: 'DOC-1', contentMd: 'New' }, 3)).toEqual({ kind: 'ability_off' });
    expect(await port.docAction('archive', 'DOC-1', 4)).toEqual({ kind: 'ability_off' });
  });

  it('[api:brain-structure-routes] listHierarchy reads the core with the "Local only" rule and counts the nodes in the span', async () => {
    const listChatHierarchy = vi.fn<ApiCore['listChatHierarchy']>(() => Promise.resolve(TREE));
    expect(await portFor({ listChatHierarchy }).listHierarchy()).toEqual(TREE);
    expect(listChatHierarchy.mock.calls[0]?.slice(1)).toEqual([{ hideLocalOnly: true }]);
    expect(tracing.spans().find((span) => span.name === 'chat.tool')?.attributes).toMatchObject({ 'chat.tool_name': 'list_hierarchy', 'chat.result_count': 1 });
  });
});

describe('[api:brain-structure-routes] the structure actions in the parts of the answer', () => {
  function turn(): StartedChatTurn {
    const userMessage = ChatMessageOutput.parse({ id: randomUUID(), role: 'user', status: null, markdown: 'create', createdAt: NOW, context: [], feedback: null });
    return { kind: 'started', conversationId: CONVERSATION_ID, userMessage, assistantMessageId: MESSAGE_ID, question: 'create the folder "Construction" in "Home"', history: [], contextSources: [] };
  }

  function structureCore(overrides: Partial<ApiCore> = {}) {
    const finished: FinishChatTurnInput[] = [];
    const applyChatStructureAction = vi.fn<ApiCore['applyChatStructureAction']>(() => Promise.resolve({ kind: 'applied', action: ACTION }));
    const core: Partial<ApiCore> = {
      startChatTurn: () => Promise.resolve(turn()),
      finishChatTurn: (_ctx, _conversationId, answerId, input) => {
        finished.push(input);
        return Promise.resolve({
          changed: true,
          message: messageOutputOf({ id: answerId, role: 'assistant', status: input.status, seq: 2, parts: input.parts, createdAt: new Date(NOW), provider: 'fake', model: 'fake-chat', errorCode: input.errorCode }, null),
        });
      },
      listChatHierarchy: () => Promise.resolve(TREE),
      applyChatStructureAction,
      reserveAiCall: (_ctx, input) => Promise.resolve({ usageId: input.callId, provider: input.provider, day: '2026-11-30', reservedMicros: input.estimateMicros, expiresAt: '2026-11-30T12:03:00.000Z' }),
      settleAiCall: (_ctx, usageId, input) => Promise.resolve({ usageId, state: 'settled', chargedMicros: input.costMicros }),
      releaseAiCall: (_ctx, usageId) => Promise.resolve({ usageId, state: 'released' }),
      getAiUsage: () => Promise.resolve({ day: '2026-11-30', resetsAt: '2026-12-01T03:00:00.000Z', budgets: [] }),
      ...overrides,
    };
    return { core, finished, applyChatStructureAction };
  }

  const ask = (app: ReturnType<typeof createTestApp>['app']) =>
    app.request(`/workspaces/${WORKSPACE_ID}/chat/conversations/${CONVERSATION_ID}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...BEARER },
      body: JSON.stringify({ messageId: randomUUID(), text: 'create the folder "Construction" in "Home"', context: [], provider: 'fake', model: 'fake-chat' }),
    });

  it('[api:brain-structure-routes] the fake reads the tree and creates through the core; the answer stores the structure_action part and the done event carries the card', async () => {
    const { core, finished, applyChatStructureAction } = structureCore();
    const { app } = createTestApp({ core });
    const { events } = await readSse(await ask(app));
    expect(applyChatStructureAction.mock.calls[0]?.slice(1, 3)).toEqual([{ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, seq: 1 }, { action: 'create_folder', name: 'Construction', spaceId: SPACE_ID, parentFolderId: null }]);
    expect(finished[0]?.parts.filter((part) => part.type === 'structure_action')).toEqual([{ type: 'structure_action', ...ACTION }]);
    const done = events.at(-1);
    expect(done?.type === 'done' ? done.message.structureActions : undefined).toEqual([ACTION]);
    expect(events.flatMap((event) => (event.type === 'tool' && event.call.status !== 'running' ? [[event.call.label, event.call.kind]] : []))).toEqual([
      ['Checked spaces, folders and lists', 'read'],
      ['Created folder “Construction”', 'write'],
    ]);
  });

  it('[api:brain-structure-routes] the group turned off in the configuration read at the start of the turn refuses without calling the core', async () => {
    const { core, finished, applyChatStructureAction } = structureCore({
      loadAiConfig: (context) => Promise.resolve({ ...emptyAiConfig(context.workspaceId), brainAbilities: { ...DEFAULT_BRAIN_ABILITIES, structure: false } }),
    });
    const { app } = createTestApp({ core });
    const { events } = await readSse(await ask(app));
    expect(applyChatStructureAction).not.toHaveBeenCalled();
    expect(finished[0]?.parts.filter((part) => part.type === 'structure_action')).toEqual([]);
    const done = events.at(-1);
    expect(done?.type === 'done' ? done.message.markdown : undefined).toContain('This is turned off in Settings › AI.');
  });

  it('[api:brain-structure-routes] the loop that fails for no reason after an action still stores it in the parts, so it can be undone', async () => {
    const { core, finished } = structureCore({ settleAiCall: () => Promise.reject(new Error('database down')) });
    const { app } = createTestApp({ core });
    const { events } = await readSse(await ask(app));
    expect(events.at(-1)).toMatchObject({ type: 'failed', failure: { kind: 'internal' } });
    expect(finished[0]?.parts).toEqual([
      { type: 'text', text: '' },
      { type: 'structure_action', ...ACTION },
    ]);
    expect(structureActionParts([])).toEqual([]);
  });
});
