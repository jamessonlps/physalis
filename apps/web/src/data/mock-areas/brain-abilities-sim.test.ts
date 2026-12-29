import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as aiSettingsStore from './ai-settings-store';
import { aiSettingsHooks } from './ai-settings';
import * as chatStore from './chat-store';
import { buildChatActions } from './chat';
import { getState, resetState } from './engine/store';

function pickTask() {
  const state = getState();
  for (const task of Object.values(state.tasks)) {
    const list = state.lists.find((item) => item.id === task.listId);
    const other = list?.statuses.find((status) => status.id !== task.statusId && status.group !== 'closed');
    if (!task.archived && other !== undefined && task.recurrence === null) return { task, to: other };
  }
  throw new Error('the prototype has no task to edit');
}

describe('[web:brain-abilities-mock] what the Brain can do, in simulated mode', () => {
  beforeEach(() => {
    vi.stubGlobal('window', globalThis);
    vi.useFakeTimers();
    resetState();
    chatStore.resetChat();
    aiSettingsStore.resetAiSettings();
  });

  afterEach(() => {
    chatStore.resetChat();
    aiSettingsStore.resetAiSettings();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('[web:brain-abilities-mock] the store has the five groups on; turning one off and on changes it, and the same value notifies no one', async () => {
    expect(aiSettingsStore.simulatedBrainAbilities(aiSettingsStore.getAiSettingsState().brainOff)).toEqual([
      { group: 'edit_tasks', enabled: true },
      { group: 'attach_files', enabled: true },
      { group: 'edit_docs', enabled: true },
      { group: 'archive_docs', enabled: true },
      { group: 'structure', enabled: true },
    ]);
    const listener = vi.fn();
    const unsubscribe = aiSettingsStore.subscribeAiSettings(listener);
    const actions = aiSettingsHooks.useAiSettingsActions();
    expect(await actions.setBrainAbility('structure', false)).toEqual({ ok: true });
    expect(aiSettingsStore.brainAbilityEnabled('structure')).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
    await actions.setBrainAbility('structure', false);
    expect(listener).toHaveBeenCalledTimes(1);
    await actions.setBrainAbility('structure', true);
    expect(aiSettingsStore.brainAbilityEnabled('structure')).toBe(true);
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('[web:brain-abilities-mock] with "Edit tasks" off, the simulated edit answers that it is off and changes nothing', async () => {
    aiSettingsStore.setBrainAbilitySimulated('edit_tasks', false);
    const { task, to } = pickTask();
    const actions = buildChatActions();
    const send = actions.send(null, `change ${task.ref} to ${to.name}`);
    await vi.runAllTimersAsync();
    const conversationId = (await send) ?? '';
    const answer = chatStore.getChatState().conversations.find((item) => item.id === conversationId)?.messages.find((item) => item.role === 'assistant');
    expect(answer?.markdown).toBe(`I didn't change ${task.ref}: this is turned off in Settings › AI. Nothing was changed.`);
    expect(answer?.edits).toBeUndefined();
    expect(getState().tasks[task.id]?.statusId).toBe(task.statusId);
  });

  it('[web:brain-abilities-mock] the simulated undo of a structure card: a move becomes undone, a created folder is archived, repeating changes nothing, and a missing one is not found', async () => {
    const actions = buildChatActions();
    const conversation = chatStore.getChatState().conversations.find((item) => item.id === 'c-organize');
    const answer = conversation?.messages.find((item) => item.role === 'assistant');
    const [created, card] = answer?.structureActions ?? [];
    if (answer === undefined || created === undefined || card === undefined) throw new Error('the seed carries two structure cards');
    const read = () => chatStore.getChatState().conversations.find((item) => item.id === 'c-organize')?.messages.find((item) => item.id === answer.id)?.structureActions;

    expect(await actions.undoStructureAction('c-organize', answer.id, card.actionId)).toEqual({ ok: true, notice: null });
    expect(read()?.[1]).toMatchObject({ action: 'move_list', state: 'undone', nodeState: 'active' });
    expect(read()?.[0]).toMatchObject({ state: 'applied' });
    expect(await actions.undoStructureAction('c-organize', answer.id, card.actionId)).toEqual({ ok: true, notice: null });
    expect(await actions.undoStructureAction('c-organize', answer.id, 'another')).toEqual({ ok: false, reason: 'not-found' });
    expect(await actions.undoStructureAction('c-organize', 'other-message', card.actionId)).toEqual({ ok: false, reason: 'not-found' });

    expect(await actions.undoStructureAction('c-organize', answer.id, created.actionId)).toEqual({ ok: true, notice: null });
    expect(read()?.[0]).toMatchObject({ action: 'create_folder', state: 'undone', nodeState: 'archived' });
  });
});
