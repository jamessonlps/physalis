import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as chatConversation from '../../api/workflows/chat-conversation';
import * as chatStore from './chat-store';
import { buildChatActions } from './chat';
import { getState, mutate, resetState, updateTask } from './engine/store';
import { editRequestOf } from './chat-edit';
import { chatFileSlug, mockChatExport } from './chat-export';
import { mockChatUsage } from './chat-usage';
import { CHAT_PROVIDERS } from './seed/chat';

function pickTask() {
  const state = getState();
  for (const task of Object.values(state.tasks)) {
    const list = state.lists.find((item) => item.id === task.listId);
    const other = list?.statuses.find((status) => status.id !== task.statusId && status.group !== 'closed');
    const current = list?.statuses.find((status) => status.id === task.statusId);
    if (!task.archived && other !== undefined && current !== undefined && task.recurrence === null) return { task, from: current, to: other };
  }
  throw new Error('the prototype has no task to edit');
}

describe('[web:chat-edit-mock] the Brain edits and undoes in simulated mode', () => {
  beforeEach(() => {
    vi.stubGlobal('window', globalThis);
    vi.useFakeTimers();
    resetState();
    chatStore.resetChat();
  });

  afterEach(() => {
    chatStore.resetChat();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function ask(text: string) {
    const actions = buildChatActions();
    const send = actions.send(null, text);
    await vi.runAllTimersAsync();
    const conversationId = (await send) ?? '';
    const messages = chatStore.getChatState().conversations.find((item) => item.id === conversationId)?.messages ?? [];
    return { actions, conversationId, answer: messages.find((item) => item.role === 'assistant') };
  }

  it('[web:chat-edit-mock] "change TASK-n to <status>" changes the task\'s status, shows the "Edited" pill and the card before → after', async () => {
    const { task, from, to } = pickTask();
    const { answer } = await ask(`change ${task.ref} to ${to.name}`);
    expect(getState().tasks[task.id]?.statusId).toBe(to.id);
    expect(getState().tasks[task.id]?.revision).toBe(task.revision + 1);
    expect(answer?.toolCalls).toEqual([
      { id: 'e1', kind: 'read', label: `Read ${task.ref}`, status: 'done' },
      { id: 'e2', kind: 'write', label: `Edited ${task.ref}`, status: 'done' },
    ]);
    expect(answer?.edits).toHaveLength(1);
    expect(answer?.edits?.[0]).toMatchObject({ taskId: task.id, ref: task.ref, title: task.title, changes: [{ field: 'status', label: 'Status', before: from.name, after: to.name }], state: 'applied' });
    expect(answer?.edits?.[0]?.editId).not.toBe('');
    expect(answer?.markdown).toContain(`I changed ${task.ref}`);
  });

  it('[web:chat-edit-mock] Undo restores the status, marks the edit "undone", and repeating it changes nothing else', async () => {
    const { task, from, to } = pickTask();
    const { actions, conversationId, answer } = await ask(`Change ${task.ref} to ${to.name}.`);
    const editId = answer?.edits?.[0]?.editId ?? '';
    const messageId = answer?.id ?? '';

    expect(await actions.undoEdit(conversationId, messageId, editId)).toEqual({ ok: true, notice: null });
    expect(getState().tasks[task.id]?.statusId).toBe(from.id);
    const revision = getState().tasks[task.id]?.revision;
    const stored = chatStore.getChatState().conversations.find((item) => item.id === conversationId)?.messages.find((item) => item.id === messageId);
    expect(stored?.edits?.[0]?.state).toBe('undone');

    expect(await actions.undoEdit(conversationId, messageId, editId)).toEqual({ ok: true, notice: null });
    expect(getState().tasks[task.id]?.revision).toBe(revision);
  });

  it('[web:chat-edit-mock] changing the same field afterward blocks the Undo (nothing changes); an edit or a task that do not exist are "not found"', async () => {
    const { task, to } = pickTask();
    const { actions, conversationId, answer } = await ask(`change ${task.ref} to ${to.name}`);
    const editId = answer?.edits?.[0]?.editId ?? '';
    const messageId = answer?.id ?? '';
    const list = getState().lists.find((item) => item.id === task.listId);
    const third = list?.statuses.find((status) => status.id !== to.id && status.id !== task.statusId);
    const current = getState().tasks[task.id];
    if (third === undefined || current === undefined) throw new Error('the list needs a third status');
    updateTask(task.id, { statusId: third.id }, current.revision);
    const revision = getState().tasks[task.id]?.revision;

    expect(await actions.undoEdit(conversationId, messageId, editId)).toEqual({ ok: false, reason: 'changed-after' });
    expect(getState().tasks[task.id]?.statusId).toBe(third.id);
    expect(getState().tasks[task.id]?.revision).toBe(revision);
    expect(chatStore.getChatState().conversations.find((item) => item.id === conversationId)?.messages.find((item) => item.id === messageId)?.edits?.[0]?.state).toBe('applied');

    expect(await actions.undoEdit(conversationId, messageId, 'another-edit')).toEqual({ ok: false, reason: 'not-found' });
    expect(await actions.undoEdit(conversationId, 'other-message', editId)).toEqual({ ok: false, reason: 'not-found' });
    mutate((app) => ({ ...app, tasks: { ...app.tasks, [task.id]: { ...task, archived: true } } }));
    expect(await actions.undoEdit(conversationId, messageId, editId)).toEqual({ ok: false, reason: 'not-found' });
  });

  it('[web:chat-edit-mock] a task or status that do not exist, or the same status, answer only in text, with no card and no change', async () => {
    const { task, from } = pickTask();
    const before = getState().tasks[task.id];
    const missingTask = (await ask('change TASK-99999 to Completed')).answer;
    expect(missingTask?.edits).toBeUndefined();
    expect(missingTask?.markdown).toContain('TASK-99999');
    const missingStatus = (await ask(`change ${task.ref} to Status that does not exist`)).answer;
    expect(missingStatus?.edits).toBeUndefined();
    const same = (await ask(`change ${task.ref} to ${from.name}`)).answer;
    expect(same?.edits).toBeUndefined();
    expect(same?.markdown).toContain('is already');
    expect(getState().tasks[task.id]).toBe(before);
  });

  it('[web:chat-edit-mock] the edit request only counts with "change TASK-n to ..."', () => {
    expect(editRequestOf('Change task-12 to In progress!')).toEqual({ ref: 'TASK-12', statusName: 'In progress' });
    expect(editRequestOf('change TASK-3 to tomorrow')).toEqual({ ref: 'TASK-3', statusName: 'tomorrow' });
    expect(editRequestOf('what is due?')).toBeNull();
    expect(editRequestOf('change TASK-0 to x')).toBeNull();
  });
});

describe('[web:chat-edit-mock] export and usage in simulated mode', () => {
  beforeEach(() => {
    vi.stubGlobal('window', globalThis);
    vi.useFakeTimers();
    resetState();
    chatStore.resetChat();
  });

  afterEach(() => {
    chatStore.resetChat();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('[web:chat-edit-mock] export downloads a .md with the title, the question, the answer and the name <title>-<date>.md; a conversation that does not exist downloads nothing', async () => {
    const download = vi.spyOn(chatConversation, 'downloadText').mockImplementation(() => undefined);
    const actions = buildChatActions();
    const send = actions.send(null, 'Which tasks have no assignee?');
    await vi.runAllTimersAsync();
    const conversationId = (await send) ?? '';
    actions.exportConversation(conversationId);
    expect(download).toHaveBeenCalledTimes(1);
    const [fileName, markdown] = download.mock.calls[0] ?? [];
    expect(fileName).toMatch(/^which-tasks-have-no-assignee-\d{4}-\d{2}-\d{2}\.md$/);
    expect(markdown).toContain('# Which tasks have no assignee?');
    expect(markdown).toContain('Which tasks have no assignee?');
    expect(markdown).toContain('### Answer — Claude Sonnet 5.5');
    actions.exportConversation('conversation-that-does-not-exist');
    expect(download).toHaveBeenCalledTimes(1);
    download.mockRestore();
  });

  it('[web:chat-edit-mock] the Markdown shows the Brain\'s edit with its outcome; the file name has no accent or symbol and goes past 60 characters at most', () => {
    const edit = { editId: 'e', taskId: 't', ref: 'TASK-9', title: 'Review', changes: [{ field: 'status', label: 'Status', before: 'To do', after: 'In progress' }], state: 'undone' as const };
    const exported = mockChatExport('Résumé: is it "great"?', '2026-11-21T12:00:00.000Z', [
      { id: 'u', role: 'user', markdown: 'Change TASK-9', createdAt: '2026-11-21T12:00:00.000Z' },
      { id: 'a', role: 'assistant', markdown: 'Done.', createdAt: '2026-11-21T12:00:01.000Z', edits: [edit] },
    ]);
    expect(exported.fileName).toBe('resume-is-it-great-2026-11-21.md');
    expect(exported.markdown).toContain('# Résumé: is it "great"?');
    expect(exported.markdown).toContain('- Status: To do → In progress');
    expect(exported.markdown).toContain('### Answer\n');
    expect(chatFileSlug('???')).toBe('conversation');
    expect(chatFileSlug('a'.repeat(80))).toHaveLength(60);
    expect(chatFileSlug(`${'a'.repeat(59)} b`)).toBe('a'.repeat(59));
  });

  it('[web:chat-edit-mock] usage only adds the completed or stopped answers, per provider and model, from the most expensive to the cheapest; local costs zero', () => {
    const at = '2026-11-21T12:00:00.000Z';
    const answer = (id: string, model: string, markdown: string, status: 'done' | 'stopped' | 'failed' | 'streaming') => ({ id, role: 'assistant' as const, markdown, createdAt: at, model, status });
    const usage = mockChatUsage(
      [
        { id: 'q', role: 'user', markdown: 'hi', createdAt: at },
        answer('a1', 'Claude Sonnet 5.5', 'x'.repeat(100), 'done'),
        answer('a2', 'Claude Sonnet 5.5', 'x'.repeat(10), 'stopped'),
        answer('a3', 'Llama 3.1', 'x'.repeat(50), 'done'),
        answer('a4', 'GPT-6.2 Sol', 'x', 'failed'),
        answer('a5', 'GPT-6.2 Sol', 'x', 'streaming'),
        answer('a6', 'Retired model', 'x', 'done'),
      ],
      CHAT_PROVIDERS,
    );
    expect(usage.rows.map((row) => [row.providerName, row.modelName, row.calls])).toEqual([
      ['Claude', 'Claude Sonnet 5.5', 2],
      ['Ollama', 'Llama 3.1', 1],
    ]);
    expect(usage.rows[1]).toMatchObject({ providerKind: 'local', costMicros: 0, inputTokens: 420 });
    expect(usage.rows[0]?.costMicros).toBeGreaterThan(0);
    expect(usage.total.calls).toBe(3);
    expect(usage.total.costMicros).toBe(usage.rows[0]?.costMicros);
    expect(usage.total.inputTokens).toBe(1260);
    expect(mockChatUsage([], CHAT_PROVIDERS)).toEqual({ rows: [], total: { calls: 0, inputTokens: 0, outputTokens: 0, costMicros: 0 } });
    const unknownPrice = mockChatUsage([answer('a', 'M', 'x', 'done')], [{ id: 'new', name: 'New', kind: 'cloud', models: [{ id: 'm', name: 'M', description: '' }] }]);
    expect(unknownPrice.rows[0]?.costMicros).toBe((420 + 1) * 3);
    expect(chatStore.usageOf('conversation-that-does-not-exist').rows).toEqual([]);
  });
});
