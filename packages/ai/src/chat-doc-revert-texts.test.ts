import { randomUUID } from 'node:crypto';
import { DEFAULT_BRAIN_ABILITIES, ChatSource, type ChatDocEditInput, type ReserveAiCallInput } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { CHAT_PROMPT_VERSION, CHAT_SYSTEM_HEADER, chatSystemPrompt } from './chat-prompt.ts';
import { runChatAnswer } from './chat-run.ts';
import { CHAT_TOOL_SPECS, EditSlot, runEditDoc, type ChatToolPort } from './chat-tools.ts';
import { readAiEnv } from './env.ts';
import type { AiBudgetPort } from './guarded-call.ts';
import { createAiRuntime } from './runtime.ts';

const DOC = ChatSource.parse({
  kind: 'doc',
  id: randomUUID(),
  ref: 'DOC-3',
  title: 'Q4 plan',
  revision: 1,
  where: 'Work',
  body: 'First.\n\nSecond.',
  excerpt: 'First.',
  citable: true,
  localOnly: false,
  spaceIds: [],
  mentions: [],
  task: null,
});

function docPort() {
  const edits: ChatDocEditInput[] = [];
  const port: ChatToolPort = {
    search: () => Promise.resolve([]),
    readItem: () => Promise.resolve(DOC),
    listTasks: () => Promise.resolve(null),
    getContext: () => Promise.resolve(null),
    proposalList: () => Promise.resolve(null),
    proposalFiles: () => Promise.resolve([]),
    proposalStatus: () => Promise.resolve(null),
    session: () => Promise.resolve({ person: { name: 'Bia', actorId: randomUUID() }, workspaceName: 'Studio', page: null }),
    listLists: () => Promise.resolve({ lists: [], more: 0 }),
    updateTask: () => Promise.reject(new Error('without task edit in this test')),
    attachFile: () => Promise.reject(new Error('no attachment in this test')),
    editDoc: (input) => {
      edits.push(input);
      return Promise.resolve({ kind: 'applied', ref: 'DOC-3', title: 'Q4 plan' });
    },
    linkDoc: () => Promise.reject(new Error('no doc linking in this test')),
    unlinkDoc: () => Promise.reject(new Error('no doc linking in this test')),
    docAction: () => Promise.reject(new Error('no doc action in this test')),
    listDocs: () => Promise.resolve([]),
    listHierarchy: () => Promise.resolve({ nodes: [], truncated: false }),
    structureAction: () => Promise.resolve({ kind: 'not_found', resource: 'space' }),
  };
  return { port, edits };
}

function openBudget(): AiBudgetPort {
  return {
    reserveAiCall: (_context, input: ReserveAiCallInput) =>
      Promise.resolve({ usageId: input.callId, provider: input.provider, day: '2026-11-30', reservedMicros: input.estimateMicros, expiresAt: '2026-11-30T12:03:00.000Z' }),
    settleAiCall: (_context, usageId, input) => Promise.resolve({ usageId, state: 'settled', chargedMicros: input.costMicros }),
    releaseAiCall: (_context, usageId) => Promise.resolve({ usageId, state: 'released' }),
  };
}

describe('[ai:brain-revert-texts] the texts of the Brain doc edit with an undo by the card', () => {
  it('[ai:brain-revert-texts] the prompt is version 13, with the header "prompt v13"', () => {
    expect(CHAT_PROMPT_VERSION).toBe(13);
    expect(CHAT_SYSTEM_HEADER).toBe('Physalis, prompt v13: answer in the chat');
    expect(chatSystemPrompt().startsWith('Physalis, prompt v13: answer in the chat\n')).toBe(true);
  });

  it('[ai:brain-revert-texts] the prompt says the person undoes the edit by the card and that an undone edit is not redone, never that there is no undo', () => {
    const system = chatSystemPrompt();
    expect(system).toContain('The change reaches the doc in moments, and the person can undo it through the card of the edit: say in your answer what changed.');
    expect(system).toContain('If the history says the person undid an edit, do not redo it unless they ask.');
    expect(system).not.toContain('cannot be undone');
    expect(system).not.toContain('there is no undo');
  });

  it('[ai:brain-revert-texts] the description of edit_doc says the person undoes it by the card', () => {
    const description = CHAT_TOOL_SPECS.edit_doc.description;
    expect(description).toContain('The person can undo the edit through the card in the conversation.');
    expect(description).not.toContain('cannot be undone');
  });

  it('[ai:brain-revert-texts] the text the tool returns keeps the prefix "Sent the edit " and says the undo is by the card', async () => {
    const { port } = docPort();
    const sent = await runEditDoc({ ref: 'DOC-3', edits: [{ oldText: 'First.', newText: 'One.' }] }, { port, slot: new EditSlot(), locale: 'en' });
    expect(sent.failed).toBe(false);
    expect(sent.text.startsWith('Sent the edit of DOC-3 (Q4 plan): ')).toBe(true);
    expect(sent.text).toContain('through the card');
    expect(sent.text).not.toContain('cannot be undone');
  });

  it('[ai:brain-revert-texts] the fake provider answers "I edited DOC-n." to the new text, also for two passages separated by a paragraph', async () => {
    const { port, edits } = docPort();
    const answer = await runChatAnswer({
      runtime: createAiRuntime({ env: readAiEnv({ AI_PROVIDER: 'fake' }) }),
      budget: openBudget(),
      context: { workspaceId: randomUUID(), actorId: randomUUID() },
      provider: 'fake',
      model: 'fake-chat',
      question: 'replace "First.\n\nMiddle.\n\nSecond." with "One.\n\nMiddle.\n\nTwo." in DOC-3',
      history: [],
      contextSources: [],
      port,
      timeZone: 'America/Sao_Paulo',
      locale: 'en',
      abilities: DEFAULT_BRAIN_ABILITIES,
      emit: () => undefined,
      now: () => new Date('2026-11-30T15:00:00.000Z'),
    });
    expect(answer.text).toBe('I edited DOC-3. [1]');
    expect(edits).toEqual([{ ref: 'DOC-3', edits: [{ oldText: 'First.\n\nMiddle.\n\nSecond.', newText: 'One.\n\nMiddle.\n\nTwo.', replaceAll: false }] }]);
  });
});
