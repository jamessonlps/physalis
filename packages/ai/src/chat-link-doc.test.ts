import { randomUUID } from 'node:crypto';
import { DEFAULT_BRAIN_ABILITIES, type BrainAbilities, type ChatTaskDocLinkInput, type ChatTaskEdit, type ReserveAiCallInput } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { runChatAnswer, type ChatRunEvent } from './chat-run.ts';
import {
  abilityRefusal,
  ABILITY_OFF_TEXT,
  BRAIN_ABILITY_OF_TOOL,
  CHAT_TOOL_KIND,
  CHAT_TOOL_NAMES,
  CHAT_TOOL_SPECS,
  EditSlot,
  isWriteTool,
  LinkDocArgs,
  runDocLink,
  toolLabel,
  type ChatDocLinkOutcome,
  type ChatToolPort,
} from './chat-tools.ts';
import { readAiEnv } from './env.ts';
import type { AiBudgetPort } from './guarded-call.ts';
import { createAiRuntime } from './runtime.ts';

const TASK_ID = '01a1f3b4-ad97-74f9-821d-000000000012';
const EDIT_ID = '01a1f3b4-ad97-74f9-821d-0000000000e1';
const ARGS = { ref: 'TASK-12', docRef: 'DOC-5' };

const edit = (linking: boolean): ChatTaskEdit => ({
  editId: EDIT_ID,
  taskId: TASK_ID,
  ref: 'TASK-12',
  title: 'Review the contract',
  changes: [{ field: 'docLink', label: 'Doc linked', before: linking ? '—' : 'DOC-5 · Plan', after: linking ? 'DOC-5 · Plan' : '—' }],
  state: 'applied',
});

type Call = { readonly method: 'linkDoc' | 'unlinkDoc'; readonly input: ChatTaskDocLinkInput; readonly seq: number };

function linkPort(reply: (call: Call) => Promise<ChatDocLinkOutcome>) {
  const calls: Call[] = [];
  const port: ChatToolPort = {
    search: () => Promise.resolve([]),
    readItem: () => Promise.resolve(null),
    listTasks: () => Promise.resolve(null),
    getContext: () => Promise.resolve(null),
    proposalList: () => Promise.resolve(null),
    proposalFiles: () => Promise.resolve([]),
    proposalStatus: () => Promise.resolve(null),
    session: () => Promise.resolve({ person: { name: 'Bia', actorId: randomUUID() }, workspaceName: 'Studio', page: null }),
    listLists: () => Promise.resolve({ lists: [], more: 0 }),
    updateTask: () => Promise.reject(new Error('without task edit in this test')),
    attachFile: () => Promise.reject(new Error('no attachment in this test')),
    editDoc: () => Promise.reject(new Error('no doc editing in this test')),
    linkDoc: (input, seq) => {
      const call = { method: 'linkDoc', input, seq } as const;
      calls.push(call);
      return reply(call);
    },
    unlinkDoc: (input, seq) => {
      const call = { method: 'unlinkDoc', input, seq } as const;
      calls.push(call);
      return reply(call);
    },
    docAction: () => Promise.reject(new Error('no doc action in this test')),
    listDocs: () => Promise.resolve([]),
    listHierarchy: () => Promise.resolve({ nodes: [], truncated: false }),
    structureAction: () => Promise.resolve({ kind: 'not_found', resource: 'space' }),
  };
  return { port, calls };
}

const applied = (call: Call): Promise<ChatDocLinkOutcome> => Promise.resolve({ kind: 'applied', edit: edit(call.method === 'linkDoc') });

describe('[ai:chat-link-doc-tools] link_doc and unlink_doc', () => {
  it('[ai:chat-link-doc-tools] the two close CHAT_TOOL_NAMES, in this order (26 tools), as writes of the group of editing tasks, with a description and the contract input', () => {
    expect(CHAT_TOOL_NAMES).toHaveLength(26);
    expect(CHAT_TOOL_NAMES.slice(-2)).toEqual(['link_doc', 'unlink_doc']);
    for (const name of ['link_doc', 'unlink_doc'] as const) {
      expect(CHAT_TOOL_KIND[name]).toBe('write');
      expect(BRAIN_ABILITY_OF_TOOL[name]).toBe('edit_tasks');
      expect(isWriteTool(name)).toBe(true);
      expect(CHAT_TOOL_SPECS[name].schema).toBe(LinkDocArgs);
      expect(CHAT_TOOL_SPECS[name].description).toContain('The person can undo it in the conversation');
      expect(CHAT_TOOL_SPECS[name].description).toContain('Up to 10 write actions per answer');
      expect(CHAT_TOOL_SPECS[name].description).toContain('mention');
    }
    expect(CHAT_TOOL_SPECS.link_doc.description).toContain('100 docs');
    expect(CHAT_TOOL_SPECS.link_doc.description).toContain('1,000 tasks');
    expect(CHAT_TOOL_SPECS.unlink_doc.description).toContain('only the explicit link');
  });

  it('[ai:chat-link-doc-tools] the schema: the task ref (TASK-n) and the doc ref (DOC-n), nothing else', () => {
    expect(LinkDocArgs.safeParse(ARGS).success).toBe(true);
    for (const bad of [{ ref: 'DOC-5', docRef: 'DOC-5' }, { ref: 'TASK-12', docRef: 'TASK-12' }, { ref: 'TASK-12', docRef: 'FILE-1' }, { ref: 'TASK-12' }, { docRef: 'DOC-5' }, { ...ARGS, extra: 1 }, {}]) {
      expect(LinkDocArgs.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('[ai:chat-link-doc-tools] the label is in the past tense with both refs, and without valid input only the verb', () => {
    expect(toolLabel('link_doc', ARGS, 'pt-BR')).toBe('Ligou DOC-5 a TASK-12');
    expect(toolLabel('unlink_doc', ARGS, 'pt-BR')).toBe('Desligou DOC-5 de TASK-12');
    expect(toolLabel('link_doc', { ref: 'x' }, 'pt-BR')).toBe('Ligou um doc a uma tarefa');
    expect(toolLabel('unlink_doc', null, 'pt-BR')).toBe('Desligou um doc de uma tarefa');
  });

  it('[ai:chat-link-doc-tools] applied: asks the port with order 1, keeps the card, and tells the model what was done in the past tense', async () => {
    for (const name of ['link_doc', 'unlink_doc'] as const) {
      const { port, calls } = linkPort(applied);
      const slot = new EditSlot();
      const outcome = await runDocLink(name, ARGS, { port, slot, locale: 'en' });
      expect(calls).toEqual([{ method: name === 'link_doc' ? 'linkDoc' : 'unlinkDoc', input: ARGS, seq: 1 }]);
      expect(outcome).toMatchObject({ label: toolLabel(name, ARGS, 'en'), kind: 'write', resultCount: null, failed: false });
      expect(outcome.text).toBe(
        `${name === 'link_doc' ? 'Linked the doc DOC-5 to the task TASK-12' : 'Unlinked the doc DOC-5 from the task TASK-12'}. The person sees the link in the conversation and can undo it; say in your answer what you did.`,
      );
      expect(slot.edits).toEqual([edit(name === 'link_doc')]);
    }
  });

  it('[ai:chat-link-doc-tools] each refusal goes back to the model in its own short sentence, without keeping a card', async () => {
    const cases: [ChatDocLinkOutcome | Error, string][] = [
      [{ kind: 'task_not_found' }, 'The task TASK-12 was not found. Nothing was changed.'],
      [{ kind: 'doc_not_found' }, 'The doc DOC-5 was not found. Nothing was changed.'],
      [{ kind: 'task_archived' }, 'The task TASK-12 is archived and cannot take links. Nothing was changed.'],
      [{ kind: 'doc_archived' }, 'The doc DOC-5 is archived and cannot be linked. Nothing was changed.'],
      [{ kind: 'links_limit' }, 'The link limit was reached: a task links up to 100 docs, and a doc up to 1,000 tasks. Remove one first. Nothing was changed.'],
      [{ kind: 'ability_off' }, ABILITY_OFF_TEXT],
      [new Error('database down'), 'It was not possible to link the doc right now. Nothing was changed.'],
    ];
    for (const [reply, text] of cases) {
      const { port } = linkPort(() => (reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply)));
      const slot = new EditSlot();
      const outcome = await runDocLink('link_doc', ARGS, { port, slot, locale: 'en' });
      expect(outcome).toEqual({ label: "Didn't link DOC-5", kind: 'write', text, resultCount: null, failed: true });
      expect(slot.edits).toEqual([]);
    }
    const down = linkPort(() => Promise.reject(new Error('database down')));
    expect((await runDocLink('unlink_doc', ARGS, { port: down.port, slot: new EditSlot(), locale: 'en' })).text).toBe('It was not possible to unlink the doc right now. Nothing was changed.');
  });

  it('[ai:chat-link-doc-tools] a pair already linked (or not linked) is not a failure: it changes nothing and says so', async () => {
    const already = linkPort(() => Promise.resolve({ kind: 'already_linked' }));
    expect(await runDocLink('link_doc', ARGS, { port: already.port, slot: new EditSlot(), locale: 'en' })).toEqual({
      label: 'Nothing changed in TASK-12',
      kind: 'write',
      text: 'The doc DOC-5 is already linked to the task TASK-12. Nothing was changed.',
      resultCount: null,
      failed: false,
    });
    const not = linkPort(() => Promise.resolve({ kind: 'not_linked' }));
    const outcome = await runDocLink('unlink_doc', ARGS, { port: not.port, slot: new EditSlot(), locale: 'en' });
    expect(outcome).toMatchObject({ label: 'Nothing changed in TASK-12', failed: false });
    expect(outcome.text).toBe('The doc DOC-5 is not linked to the task TASK-12 by a link (only the explicit link can be removed: a mention goes away when the ref leaves the text). Nothing was changed.');
  });

  it('[ai:chat-link-doc-tools] invalid input does not call the port and says what is missing; it still takes a place in the reply', async () => {
    const { port, calls } = linkPort(applied);
    const outcome = await runDocLink('link_doc', { ref: 'TASK-12' }, { port, slot: new EditSlot(), locale: 'en' });
    expect(outcome).toMatchObject({ label: "Didn't link the doc", failed: true });
    expect(outcome.text).toBe('Invalid input (docRef): link_doc takes ref (TASK-n) and docRef (DOC-n). Nothing was changed.');
    expect((await runDocLink('unlink_doc', 'link', { port, slot: new EditSlot(), locale: 'en' })).text).toMatch(/^Invalid input \(input\):/);
    expect(calls).toEqual([]);
  });

  it('[ai:chat-link-doc-tools] the limit: the two tools share the 10 writes per reply with the others; the 11th returns an error and does not call the port', async () => {
    const { port, calls } = linkPort(applied);
    const slot = new EditSlot();
    const outcomes = [];
    for (let index = 0; index < 10; index += 1) outcomes.push(await runDocLink(index % 2 === 0 ? 'link_doc' : 'unlink_doc', ARGS, { port, slot, locale: 'en' }));
    expect(outcomes.every((outcome) => !outcome.failed)).toBe(true);
    expect(calls.map((call) => call.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const eleventh = await runDocLink('link_doc', ARGS, { port, slot, locale: 'en' });
    expect(eleventh).toEqual({ label: "Didn't link DOC-5", kind: 'write', text: 'Limit of 10 edits per answer reached. Nothing was changed.', resultCount: null, failed: true });
    expect(calls).toHaveLength(10);
    expect(slot.edits).toHaveLength(10);
  });

  it('[ai:chat-link-doc-tools] with the group of editing tasks turned off, the reply refuses before the call takes a place and the port is not asked; the other groups do not matter', () => {
    const off: BrainAbilities = { ...DEFAULT_BRAIN_ABILITIES, editTasks: false };
    for (const name of ['link_doc', 'unlink_doc'] as const) {
      expect(abilityRefusal(name, ARGS, 'en', off)).toEqual({
        label: `Turned off in Settings › AI: ${toolLabel(name, ARGS, 'en').charAt(0).toLowerCase()}${toolLabel(name, ARGS, 'en').slice(1)}`,
        kind: 'write',
        text: ABILITY_OFF_TEXT,
        resultCount: null,
        failed: true,
      });
      expect(abilityRefusal(name, ARGS, 'en', { ...DEFAULT_BRAIN_ABILITIES, structure: false, attachFiles: false, editDocs: false, archiveDocs: false })).toBeNull();
      expect(abilityRefusal(name, ARGS, 'en')).toBeNull();
    }
  });
});

function openBudget(): AiBudgetPort {
  return {
    reserveAiCall: (_context, input: ReserveAiCallInput) =>
      Promise.resolve({ usageId: input.callId, provider: input.provider, day: '2026-11-19', reservedMicros: input.estimateMicros, expiresAt: '2026-11-19T12:03:00.000Z' }),
    settleAiCall: (_context, usageId, input) => Promise.resolve({ usageId, state: 'settled', chargedMicros: input.costMicros }),
    releaseAiCall: (_context, usageId) => Promise.resolve({ usageId, state: 'released' }),
  };
}

async function fakeRun(question: string, port: ChatToolPort, abilities: BrainAbilities = DEFAULT_BRAIN_ABILITIES, events: ChatRunEvent[] = []) {
  return runChatAnswer({
    runtime: createAiRuntime({ env: readAiEnv({ AI_PROVIDER: 'fake' }) }),
    budget: openBudget(),
    context: { workspaceId: randomUUID(), actorId: randomUUID() },
    provider: 'fake',
    model: 'fake-chat',
    question,
    history: [],
    contextSources: [],
    port,
    timeZone: 'America/Sao_Paulo',
    locale: 'en',
    abilities,
    emit: (event) => events.push(event),
    now: () => new Date('2026-11-21T15:00:00.000Z'),
  });
}

describe('[ai:chat-fake-link-doc] the fake provider links and unlinks', () => {
  it('[ai:chat-fake-link-doc] "link the doc DOC-5 to the task TASK-12" calls link_doc with the two refs and the reply says it linked, with the card', async () => {
    const { port, calls } = linkPort(applied);
    const result = await fakeRun('link the doc DOC-5 to the task TASK-12, please.', port);
    expect(calls).toEqual([{ method: 'linkDoc', input: ARGS, seq: 1 }]);
    expect(result.status).toBe('done');
    expect(result.text).toBe('I linked DOC-5 to TASK-12.');
    expect(result.edits).toEqual([edit(true)]);
    expect(result.toolCalls.map((call) => [call.label, call.kind, call.status])).toEqual([['Linked DOC-5 to TASK-12', 'write', 'done']]);
  });

  it('[ai:chat-fake-link-doc] "unlink the doc DOC-5 from the task TASK-12" calls unlink_doc (not link_doc) and says it unlinked', async () => {
    const { port, calls } = linkPort(applied);
    const result = await fakeRun('unlink the doc doc-5 from the task task-12', port);
    expect(calls).toEqual([{ method: 'unlinkDoc', input: ARGS, seq: 1 }]);
    expect(result.text).toBe('I unlinked DOC-5 from TASK-12.');
    expect(result.edits).toEqual([edit(false)]);
  });

  it('[ai:chat-fake-link-doc] a refusal of the port becomes the reply "I did nothing", with the tool sentence, and keeps no card; the group off says so without calling the port', async () => {
    const refused = linkPort(() => Promise.resolve({ kind: 'doc_archived' }));
    const failed = await fakeRun('link the doc DOC-5 to the task TASK-12', refused.port);
    expect(failed.text).toBe('I did nothing in TASK-12: The doc DOC-5 is archived and cannot be linked. Nothing was changed.');
    expect(failed.edits).toEqual([]);

    const unchanged = linkPort(() => Promise.resolve({ kind: 'already_linked' }));
    expect((await fakeRun('link the doc DOC-5 to the task TASK-12', unchanged.port)).text).toBe('I did nothing in TASK-12: The doc DOC-5 is already linked to the task TASK-12. Nothing was changed.');

    const off = linkPort(applied);
    const blocked = await fakeRun('link the doc DOC-5 to the task TASK-12', off.port, { ...DEFAULT_BRAIN_ABILITIES, editTasks: false });
    expect(off.calls).toEqual([]);
    expect(blocked.text).toBe(`I did nothing in TASK-12: ${ABILITY_OFF_TEXT}`);
  });
});
