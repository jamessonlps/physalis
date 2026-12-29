import { randomUUID } from 'node:crypto';
import { BRAIN_ABILITY_KEYS, ChatDocAction, ChatDocListItem, ChatHierarchyOutput, ChatSource, ChatTaskEdit, type ChatStructureAction, type Locale } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { chatSystemPrompt } from './chat-prompt.ts';
import { TOOL_LABELS } from './chat-tool-labels.ts';
import {
  CHAT_TOOL_KIND,
  CHAT_TOOL_NAMES,
  CHAT_TOOL_SPECS,
  EditSlot,
  ProposalSlot,
  SourceRegistry,
  abilityRefusal,
  isWriteTool,
  runAttachFile,
  runBasicTool,
  runChatTool,
  runDocLifecycle,
  runDocLink,
  runEditDoc,
  runProposeTasks,
  runStructureAction,
  runUpdateTask,
  toolLabel,
  type ChatAttachOutcome,
  type ChatDocActionOutcome,
  type ChatDocEditOutcome,
  type ChatDocLinkOutcome,
  type ChatEditOutcome,
  type ChatOpenPage,
  type ChatStructureOutcome,
  type ChatStructureToolName,
  type ChatToolName,
  type ChatToolPort,
} from './chat-tools.ts';

const SCREEN_NAMES = ['Configurações › IA', 'Lixeira', 'Arquivadas', 'Só local'] as const;
const PORTUGUESE = /[ãõçáéíóúâêôà]|(?<![\p{L}_])(?:nada|para|com|uma|que|foi|pela|pelo|dos|das|tarefas?|listas?|pasta|arquivo|pessoa|pedido|agora|mais|editar|criar|mover|lixeira|arquivadas|fonte|tipo|local:)(?![\p{L}_])/iu;

const UUID = '019a0000-0000-7000-8000-000000000001';
const NOW = new Date('2026-11-21T23:15:00Z');

const SOURCE = ChatSource.parse({
  kind: 'task',
  id: UUID,
  ref: 'TASK-12',
  title: 'Contract',
  revision: 2,
  where: 'Work',
  body: 'Body',
  excerpt: 'Body',
  citable: true,
  localOnly: false,
  spaceIds: [],
  mentions: [],
  task: null,
});

const EDIT = ChatTaskEdit.parse({ editId: UUID, taskId: UUID, ref: 'TASK-12', title: 'Contract', changes: [{ field: 'title', label: 'Title', before: 'A', after: 'B' }], state: 'applied' });
const DOC_ACTION = ChatDocAction.parse({ actionId: UUID, docId: UUID, ref: 'DOC-3', title: 'Plan', action: 'archive', state: 'applied', docState: 'archived' });
const STRUCTURE: ChatStructureAction = { actionId: UUID, action: 'move_list', nodeKind: 'list', nodeId: UUID, ref: null, name: 'Shopping', from: ['Home'], to: ['Home', 'Works'], reordered: false, state: 'applied', nodeState: 'active' };

const UPDATE: Readonly<Record<ChatEditOutcome['kind'], ChatEditOutcome>> = {
  applied: { kind: 'applied', edit: EDIT, revision: 3 },
  unchanged: { kind: 'unchanged', revision: 2 },
  unknown_status: { kind: 'unknown_status', statuses: ['Todo', 'Done'] },
  not_found: { kind: 'not_found' },
  conflict: { kind: 'conflict' },
  archived: { kind: 'archived' },
  invalid_dates: { kind: 'invalid_dates' },
  ability_off: { kind: 'ability_off' },
};
const ATTACH: Readonly<Record<ChatAttachOutcome['kind'], ChatAttachOutcome>> = {
  applied: { kind: 'applied', edit: EDIT },
  already_attached: { kind: 'already_attached' },
  task_not_found: { kind: 'task_not_found' },
  file_not_found: { kind: 'file_not_found' },
  archived: { kind: 'archived' },
  ability_off: { kind: 'ability_off' },
};
const DOC_EDIT: Readonly<Record<ChatDocEditOutcome['kind'], ChatDocEditOutcome>> = {
  applied: { kind: 'applied', ref: 'DOC-3', title: 'Plan' },
  not_found: { kind: 'not_found' },
  archived: { kind: 'archived' },
  text_not_found: { kind: 'text_not_found' },
  ambiguous_match: { kind: 'ambiguous_match' },
  too_big: { kind: 'too_big' },
  rewrite_too_long: { kind: 'rewrite_too_long' },
  no_change: { kind: 'no_change' },
  ability_off: { kind: 'ability_off' },
};
const LIFECYCLE: Readonly<Record<ChatDocActionOutcome['kind'], ChatDocActionOutcome>> = {
  applied: { kind: 'applied', action: DOC_ACTION },
  not_found: { kind: 'not_found' },
  already_archived: { kind: 'already_archived' },
  not_archived: { kind: 'not_archived' },
  not_in_trash: { kind: 'not_in_trash' },
  location_archived: { kind: 'location_archived' },
  ability_off: { kind: 'ability_off' },
};
const LINK: Readonly<Record<ChatDocLinkOutcome['kind'], ChatDocLinkOutcome>> = {
  applied: { kind: 'applied', edit: EDIT },
  already_linked: { kind: 'already_linked' },
  not_linked: { kind: 'not_linked' },
  task_not_found: { kind: 'task_not_found' },
  doc_not_found: { kind: 'doc_not_found' },
  task_archived: { kind: 'task_archived' },
  doc_archived: { kind: 'doc_archived' },
  links_limit: { kind: 'links_limit' },
  ability_off: { kind: 'ability_off' },
};
const STRUCTURES: readonly ChatStructureOutcome[] = [
  { kind: 'applied', action: STRUCTURE },
  { kind: 'applied', action: { ...STRUCTURE, reordered: true } },
  { kind: 'applied', action: { ...STRUCTURE, action: 'create_list', from: null } },
  { kind: 'applied', action: { ...STRUCTURE, action: 'reorder_space', from: null, to: null, reordered: true } },
  { kind: 'unchanged', name: 'Shopping' },
  { kind: 'not_found', resource: 'space' },
  { kind: 'not_found', resource: 'folder' },
  { kind: 'not_found', resource: 'list' },
  { kind: 'not_found', resource: 'doc' },
  { kind: 'local_only' },
  { kind: 'folder_cycle' },
  { kind: 'folder_too_deep' },
  { kind: 'folder_outside_space' },
  { kind: 'order' },
  { kind: 'policy_change' },
  { kind: 'ability_off' },
];

const LIST = { id: UUID, name: 'Scripts', where: 'Channel › Videos', spaceId: UUID, statuses: [{ name: 'Todo', group: 'not_started' }, { name: 'Doing', group: 'active' }, { name: 'Done', group: 'closed' }], localOnly: false } as const;

function port(overrides: Partial<ChatToolPort> = {}): ChatToolPort {
  const down = () => Promise.reject(new Error('down'));
  return {
    search: down,
    readItem: down,
    listTasks: down,
    getContext: down,
    proposalList: down,
    proposalFiles: down,
    proposalStatus: down,
    session: down,
    listLists: down,
    updateTask: down,
    attachFile: down,
    editDoc: down,
    linkDoc: down,
    unlinkDoc: down,
    docAction: down,
    listDocs: down,
    listHierarchy: down,
    structureAction: down,
    ...overrides,
  };
}

const full = (): EditSlot => {
  const slot = new EditSlot();
  while (slot.claim() !== null);
  return slot;
};

const ARGS: Readonly<Record<ChatToolName, unknown>> = {
  search: { query: 'contract' },
  read_item: { ref: 'TASK-12' },
  list_tasks: { listId: UUID },
  get_context: { ref: 'TASK-12' },
  propose_tasks: { tasks: [{ title: 'Review' }] },
  get_current_time: {},
  calculate_dates: { items: [{ label: 'due', steps: [] }] },
  get_session: {},
  list_lists: {},
  update_task: { ref: 'TASK-12', expectedRevision: 2, changes: { title: 'B' } },
  attach_file: { ref: 'TASK-12', fileRef: 'FILE-1' },
  edit_doc: { ref: 'DOC-3', edits: [{ oldText: 'a', newText: 'b' }] },
  archive_doc: { ref: 'DOC-3' },
  delete_doc: { ref: 'DOC-3' },
  restore_doc: { ref: 'DOC-3' },
  restore_doc_from_trash: { ref: 'DOC-3' },
  list_docs: {},
  list_hierarchy: {},
  create_folder: { name: 'Works', spaceId: UUID },
  create_list: { name: 'Shopping', spaceId: UUID },
  move_folder: { folderId: UUID, spaceId: UUID, parentFolderId: null },
  move_list: { listId: UUID, spaceId: UUID, folderId: null },
  move_doc: { doc: 'DOC-3', location: { kind: 'list', id: UUID } },
  reorder_space: { spaceId: UUID, beforeSpaceId: randomUUID() },
  link_doc: { ref: 'TASK-12', docRef: 'DOC-3' },
  unlink_doc: { ref: 'TASK-12', docRef: 'DOC-3' },
};

const STRUCTURE_NAMES: readonly ChatStructureToolName[] = ['create_folder', 'create_list', 'move_folder', 'move_list', 'move_doc', 'reorder_space'];

async function everyResult(): Promise<string[]> {
  const texts: string[] = [];
  const keep = async (outcome: Promise<{ readonly text: string }>): Promise<void> => {
    texts.push((await outcome).text);
  };
  const locale: Locale = 'en';
  const write = (answer: Partial<ChatToolPort>, slot = new EditSlot()) => ({ port: port(answer), slot, locale });

  const sources = ['search', 'read_item', 'list_tasks', 'get_context'] as const;
  const many = Array.from({ length: 40 }, (_, index) => ChatSource.parse({ ...SOURCE, id: randomUUID(), ref: `TASK-${String(index + 1)}`, body: 'x'.repeat(2000) }));
  for (const name of sources) {
    for (const answer of [[SOURCE], [], many]) {
      await keep(runChatTool(name, ARGS[name], port({ search: () => Promise.resolve(answer), readItem: () => Promise.resolve(answer[0] ?? null), listTasks: () => Promise.resolve(answer), getContext: () => Promise.resolve(answer) }), new SourceRegistry(), locale));
    }
    await keep(runChatTool(name, ARGS[name], port(), new SourceRegistry(), locale));
    await keep(runChatTool(name, {}, port(), new SourceRegistry(), locale));
  }

  const basic = (answer: Partial<ChatToolPort>) => ({ port: port(answer), now: () => NOW, timeZone: 'America/Sao_Paulo', locale, registry: new SourceRegistry() });
  await keep(runBasicTool('get_current_time', {}, basic({})));
  await keep(runBasicTool('get_current_time', {}, { ...basic({}), timeZone: 'Nowhere/City' }));
  await keep(runBasicTool('calculate_dates', ARGS.calculate_dates, basic({})));
  await keep(runBasicTool('calculate_dates', { items: [{ label: 'x', from: '2026-02-30', steps: [] }] }, basic({})));
  await keep(runBasicTool('calculate_dates', { items: [{ label: 'x', from: '2200-12-31', steps: [{ op: 'add', amount: 2, unit: 'days' }] }] }, basic({})));
  await keep(runBasicTool('calculate_dates', {}, basic({})));
  const pages: (ChatOpenPage | null)[] = [
    null,
    { kind: 'list', list: LIST },
    { kind: 'list', list: { ...LIST, where: '', statuses: [], localOnly: true } },
    { kind: 'task', ref: 'TASK-12', title: 'Contract', list: { id: UUID, name: 'Scripts' }, localOnly: false },
    { kind: 'doc', ref: 'DOC-3', title: 'Plan', localOnly: false },
  ];
  for (const page of pages) await keep(runBasicTool('get_session', {}, basic({ session: () => Promise.resolve({ person: { name: 'Bia', actorId: UUID }, workspaceName: 'Studio', page }) })));
  await keep(runBasicTool('get_session', {}, basic({})));
  const huge = { ...LIST, statuses: Array.from({ length: 30 }, () => ({ name: 'n'.repeat(60), group: 'active' as const })) };
  for (const answer of [{ lists: [LIST], more: 0 }, { lists: [LIST], more: 1 }, { lists: [LIST], more: 5 }, { lists: [], more: 0 }, { lists: Array.from({ length: 30 }, () => ({ ...huge, id: randomUUID() })), more: 0 }]) {
    await keep(runBasicTool('list_lists', {}, basic({ listLists: () => Promise.resolve(answer) })));
    await keep(runBasicTool('list_lists', { query: 'x' }, basic({ listLists: () => Promise.resolve(answer) })));
  }
  const numbered = basic({ listLists: () => Promise.resolve({ lists: [LIST], more: 0 }) });
  for (let index = 0; index < 30; index += 1) numbered.registry.add({ ...SOURCE, id: randomUUID() });
  await keep(runBasicTool('list_lists', {}, numbered));
  await keep(runBasicTool('list_lists', {}, basic({})));
  const doc = { ref: 'DOC-3', title: 'Plan', updatedAt: NOW.toISOString(), archivedAt: null, deletedAt: null, daysLeft: null };
  const docs = [
    { ...doc, state: 'active' },
    { ...doc, state: 'archived', archivedAt: NOW.toISOString() },
    { ...doc, state: 'trash', deletedAt: NOW.toISOString(), daysLeft: 1 },
    { ...doc, state: 'trash', deletedAt: NOW.toISOString(), daysLeft: 9 },
  ].map((item) => ChatDocListItem.parse(item));
  await keep(runBasicTool('list_docs', {}, basic({ listDocs: () => Promise.resolve(docs) })));
  await keep(runBasicTool('list_docs', { limit: 1 }, basic({ listDocs: () => Promise.resolve(docs.slice(0, 1)) })));
  for (const state of ['active', 'archived', 'trash']) await keep(runBasicTool('list_docs', { state }, basic({ listDocs: () => Promise.resolve([]) })));
  await keep(runBasicTool('list_docs', { query: 'x' }, basic({ listDocs: () => Promise.resolve([]) })));
  await keep(runBasicTool('list_docs', { limit: 999 }, basic({})));
  await keep(runBasicTool('list_docs', { order: 'manual' }, basic({})));
  await keep(runBasicTool('list_docs', {}, basic({})));
  const node = { kind: 'space', id: UUID, spaceId: UUID, name: 'Home', path: ['Home'] };
  for (const tree of [{ nodes: [node, { ...node, kind: 'folder' }, { ...node, kind: 'list', localOnly: true }], truncated: true }, { nodes: [], truncated: false }]) {
    await keep(runBasicTool('list_hierarchy', {}, basic({ listHierarchy: () => Promise.resolve(ChatHierarchyOutput.parse(tree)) })));
  }
  await keep(runBasicTool('list_hierarchy', { x: 1 }, basic({})));
  await keep(runBasicTool('list_hierarchy', {}, basic({})));

  const propose = (args: unknown, answer: Partial<ChatToolPort>, slot = new ProposalSlot()) => keep(runProposeTasks(args, { port: port(answer), slot, cloud: false, newId: () => UUID, locale }));
  const tasks = [{ title: 'Review', fileRefs: ['FILE-1', 'FILE-2'] }];
  const files = () => Promise.resolve([{ fileId: UUID, ref: 'FILE-1' as const, name: 'a.pdf' }]);
  const taken = new ProposalSlot();
  await propose({ tasks }, { proposalFiles: files }, taken);
  await propose({ tasks }, { proposalFiles: files }, taken);
  await propose({}, {});
  await propose({ tasks }, {});
  await propose({ tasks, replacesProposalId: 'not-an-id' }, {});
  await propose({ tasks, replacesProposalId: 7 }, {});
  const outcomes = [null, { state: 'accepted', tasks: [{ ref: 'TASK-8' }] }, { state: 'accepted', tasks: [] }, { state: 'discarded' }, { state: 'superseded' }] as const;
  for (const outcome of outcomes) {
    const status = outcome === null ? { outcome: null } : { outcome: z.custom<NonNullable<Awaited<ReturnType<ChatToolPort['proposalStatus']>>>['outcome']>().parse(outcome) };
    await propose({ tasks, replacesProposalId: UUID }, { proposalStatus: () => Promise.resolve(status), proposalFiles: files });
  }
  await propose({ tasks, replacesProposalId: UUID }, { proposalStatus: () => Promise.resolve(null) });

  for (const outcome of Object.values(UPDATE)) await keep(runUpdateTask(ARGS.update_task, write({ updateTask: () => Promise.resolve(outcome) })));
  for (const outcome of Object.values(ATTACH)) await keep(runAttachFile(ARGS.attach_file, write({ attachFile: () => Promise.resolve(outcome) })));
  for (const outcome of Object.values(DOC_EDIT)) await keep(runEditDoc(ARGS.edit_doc, write({ editDoc: () => Promise.resolve(outcome) })));
  for (const name of ['archive_doc', 'delete_doc', 'restore_doc', 'restore_doc_from_trash'] as const) {
    for (const outcome of Object.values(LIFECYCLE)) await keep(runDocLifecycle(name, ARGS[name], write({ docAction: () => Promise.resolve(outcome) })));
    for (const slot of [new EditSlot(), full()]) await keep(runDocLifecycle(name, ARGS[name], write({}, slot)));
    await keep(runDocLifecycle(name, {}, write({})));
  }
  for (const name of ['link_doc', 'unlink_doc'] as const) {
    for (const outcome of Object.values(LINK)) await keep(runDocLink(name, ARGS[name], write({ linkDoc: () => Promise.resolve(outcome), unlinkDoc: () => Promise.resolve(outcome) })));
    for (const slot of [new EditSlot(), full()]) await keep(runDocLink(name, ARGS[name], write({}, slot)));
    await keep(runDocLink(name, {}, write({})));
  }
  for (const name of STRUCTURE_NAMES) {
    for (const outcome of STRUCTURES) await keep(runStructureAction(name, ARGS[name], write({ structureAction: () => Promise.resolve(outcome) })));
    for (const slot of [new EditSlot(), full()]) await keep(runStructureAction(name, ARGS[name], write({}, slot)));
    await keep(runStructureAction(name, {}, write({})));
  }
  for (const [name, run] of [['update_task', runUpdateTask], ['attach_file', runAttachFile], ['edit_doc', runEditDoc]] as const) {
    for (const slot of [new EditSlot(), full()]) await keep(run(ARGS[name], write({}, slot)));
    await keep(run({}, write({})));
  }
  for (const name of CHAT_TOOL_NAMES.filter(isWriteTool)) texts.push(abilityRefusal(name, ARGS[name], locale, allOff())?.text ?? '');
  return texts;
}

const allOff = () => ({ editTasks: false, attachFiles: false, editDocs: false, archiveDocs: false, structure: false });

describe('[ai:chat-prompt-english] what the model reads is in English', () => {
  it('[ai:chat-prompt-english] the system text, with Portuguese only in the four screen names', () => {
    let system = chatSystemPrompt();
    for (const name of SCREEN_NAMES) {
      expect(system).toContain(`= "${name}"`);
      system = system.replace(`= "${name}"`, '');
    }
    expect(system).not.toMatch(PORTUGUESE);
  });

  it('[ai:chat-prompt-english] the description and the input schema of every tool', () => {
    for (const name of CHAT_TOOL_NAMES) {
      const { description, schema } = CHAT_TOOL_SPECS[name];
      expect(description, name).not.toMatch(PORTUGUESE);
      expect(JSON.stringify(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' })), name).not.toMatch(PORTUGUESE);
    }
  });

  it('[ai:chat-prompt-english] the result of every tool in every outcome: success, empty, refusal, limit, invalid input, port down and group off', async () => {
    const texts = await everyResult();
    expect(texts.length).toBeGreaterThan(200);
    for (const text of texts) {
      expect(text).not.toBe('');
      expect(text).not.toMatch(PORTUGUESE);
    }
  });
});

const LABELS: Readonly<Record<ChatToolName, readonly [string, string]>> = {
  search: ['Searched tasks and docs for "contract"', 'Buscou "contract" em tarefas e docs'],
  read_item: ['Read TASK-12', 'Leu TASK-12'],
  list_tasks: ['Listed tasks', 'Listou tarefas'],
  get_context: ['Read the context of TASK-12', 'Leu o contexto de TASK-12'],
  propose_tasks: ['Proposed tasks', 'Propôs tarefas'],
  get_current_time: ['Checked the date and time', 'Consultou a data e a hora'],
  calculate_dates: ['Calculated 1 date', 'Calculou 1 data'],
  get_session: ['Viewed the open page', 'Viu a página aberta'],
  list_lists: ['Checked the lists', 'Consultou as listas'],
  update_task: ['Edited TASK-12', 'Editou TASK-12'],
  attach_file: ['Attached FILE-1 to TASK-12', 'Anexou FILE-1 em TASK-12'],
  edit_doc: ['Edited DOC-3', 'Editou DOC-3'],
  archive_doc: ['Archived DOC-3', 'Arquivou DOC-3'],
  delete_doc: ['Moved DOC-3 to Trash', 'Mandou para a Lixeira DOC-3'],
  restore_doc: ['Restored DOC-3', 'Restaurou DOC-3'],
  restore_doc_from_trash: ['Restored DOC-3 from Trash', 'Restaurou da Lixeira DOC-3'],
  list_docs: ['Checked the docs', 'Consultou os docs'],
  list_hierarchy: ['Checked spaces, folders and lists', 'Consultou os espaços, as pastas e as listas'],
  create_folder: ['Created folder “Works”', 'Criou a pasta “Works”'],
  create_list: ['Created list “Shopping”', 'Criou a lista “Shopping”'],
  move_folder: ['Moved a folder', 'Moveu uma pasta'],
  move_list: ['Moved a list', 'Moveu uma lista'],
  move_doc: ['Moved doc DOC-3', 'Moveu o doc DOC-3'],
  reorder_space: ['Reordered a space', 'Reordenou um espaço'],
  link_doc: ['Linked DOC-3 to TASK-12', 'Ligou DOC-3 a TASK-12'],
  unlink_doc: ['Unlinked DOC-3 from TASK-12', 'Desligou DOC-3 de TASK-12'],
};

const FAILED: Readonly<Partial<Record<ChatToolName, readonly [string, string]>>> = {
  update_task: ["Didn't edit TASK-12", 'Não editou TASK-12'],
  attach_file: ["Didn't attach FILE-1 to TASK-12", 'Não anexou FILE-1 em TASK-12'],
  edit_doc: ["Didn't edit DOC-3", 'Não editou DOC-3'],
  archive_doc: ["Didn't archive DOC-3", 'Não arquivou DOC-3'],
  delete_doc: ["Didn't move DOC-3 to Trash", 'Não mandou para a Lixeira DOC-3'],
  restore_doc: ["Didn't restore DOC-3", 'Não restaurou DOC-3'],
  restore_doc_from_trash: ["Didn't restore DOC-3 from Trash", 'Não restaurou da Lixeira DOC-3'],
  create_folder: ["Didn't create the folder", 'Não criou a pasta'],
  create_list: ["Didn't create the list", 'Não criou a lista'],
  move_folder: ["Didn't move the folder", 'Não moveu a pasta'],
  move_list: ["Didn't move the list", 'Não moveu a lista'],
  move_doc: ["Didn't move the doc", 'Não moveu o doc'],
  reorder_space: ["Didn't reorder the space", 'Não reordenou o espaço'],
  link_doc: ["Didn't link DOC-3", 'Não ligou o doc DOC-3'],
  unlink_doc: ["Didn't unlink DOC-3", 'Não desligou o doc DOC-3'],
};

async function failedLabel(name: ChatToolName, locale: Locale): Promise<string> {
  const options = { port: port(), slot: new EditSlot(), locale };
  const args = ARGS[name];
  switch (name) {
    case 'update_task':
      return (await runUpdateTask(args, options)).label;
    case 'attach_file':
      return (await runAttachFile(args, options)).label;
    case 'edit_doc':
      return (await runEditDoc(args, options)).label;
    case 'archive_doc':
    case 'delete_doc':
    case 'restore_doc':
    case 'restore_doc_from_trash':
      return (await runDocLifecycle(name, args, options)).label;
    case 'link_doc':
    case 'unlink_doc':
      return (await runDocLink(name, args, options)).label;
    case 'create_folder':
    case 'create_list':
    case 'move_folder':
    case 'move_list':
    case 'move_doc':
    case 'reorder_space':
      return (await runStructureAction(name, args, options)).label;
    case 'search':
    case 'read_item':
    case 'list_tasks':
    case 'get_context':
    case 'propose_tasks':
    case 'get_current_time':
    case 'calculate_dates':
    case 'get_session':
    case 'list_lists':
    case 'list_docs':
    case 'list_hierarchy':
      throw new Error(`${name} is not a write`);
  }
}

describe('[ai:chat-tool-labels-locale] the labels of the queries in the language of the person', () => {
  it('[ai:chat-tool-labels-locale] every tool, in both languages', () => {
    expect(Object.keys(LABELS)).toEqual([...CHAT_TOOL_NAMES]);
    for (const name of CHAT_TOOL_NAMES) expect([toolLabel(name, ARGS[name], 'en'), toolLabel(name, ARGS[name], 'pt-BR')]).toEqual(LABELS[name]);
  });

  it('[ai:chat-tool-labels-locale] every tool without valid input has its own label in each language', () => {
    for (const name of CHAT_TOOL_NAMES) {
      const en = toolLabel(name, null, 'en');
      expect(en).not.toBe(toolLabel(name, null, 'pt-BR'));
      expect(en).not.toMatch(PORTUGUESE);
    }
  });

  it('[ai:chat-tool-labels-locale] every write that fails, in both languages', async () => {
    expect(Object.keys(FAILED)).toEqual(CHAT_TOOL_NAMES.filter(isWriteTool));
    for (const name of CHAT_TOOL_NAMES.filter(isWriteTool)) expect([await failedLabel(name, 'en'), await failedLabel(name, 'pt-BR')]).toEqual(FAILED[name]);
  });

  it('[ai:chat-tool-labels-locale] every write of a group turned off, in both languages', () => {
    expect(Object.values(BRAIN_ABILITY_KEYS)).toHaveLength(5);
    for (const name of CHAT_TOOL_NAMES) {
      const en = abilityRefusal(name, ARGS[name], 'en', allOff());
      const pt = abilityRefusal(name, ARGS[name], 'pt-BR', allOff());
      if (CHAT_TOOL_KIND[name] !== 'write') {
        expect([en, pt]).toEqual([null, null]);
        continue;
      }
      const [enLabel, ptLabel] = LABELS[name];
      expect(en?.label).toBe(`Turned off in Settings › AI: ${enLabel.charAt(0).toLowerCase()}${enLabel.slice(1)}`);
      expect(pt?.label).toBe(`Desligado em Configurações › IA: ${ptLabel.charAt(0).toLowerCase()}${ptLabel.slice(1)}`);
    }
  });

  it('[ai:chat-tool-labels-locale] the variants and the labels of nothing to do', () => {
    for (const [locale, expected] of [
      ['en', ['Searched tasks and docs', 'Read an item', 'Read the context of an item', 'Calculated dates', 'Calculated 2 dates', 'Searched lists: “x”', 'Checked the archived docs', 'Checked the docs in Trash', 'Nothing changed in TASK-12', 'Nothing changed: moved a list', 'Already attached to TASK-12']],
      ['pt-BR', ['Buscou em tarefas e docs', 'Leu um item', 'Leu o contexto de um item', 'Calculou datas', 'Calculou 2 datas', 'Procurou listas: “x”', 'Consultou os docs arquivados', 'Consultou os docs da Lixeira', 'Nada mudou em TASK-12', 'Nada mudou: moveu uma lista', 'Já estava anexado em TASK-12']],
    ] as const) {
      const labels = TOOL_LABELS[locale];
      expect([
        toolLabel('search', {}, locale),
        toolLabel('read_item', {}, locale),
        toolLabel('get_context', {}, locale),
        toolLabel('calculate_dates', {}, locale),
        toolLabel('calculate_dates', { items: [{ label: 'a', steps: [] }, { label: 'b', steps: [] }] }, locale),
        toolLabel('list_lists', { query: 'x' }, locale),
        toolLabel('list_docs', { state: 'archived' }, locale),
        toolLabel('list_docs', { state: 'trash' }, locale),
        labels.nothingChangedIn('TASK-12'),
        labels.nothingChanged(toolLabel('move_list', {}, locale)),
        labels.alreadyAttached('TASK-12'),
      ]).toEqual(expected);
      for (const label of [labels.notUpdated(null), labels.notAttached(null), labels.notEditedDoc(null), labels.notLinked(null), labels.notUnlinked(null), ...Object.values(labels.notDocAction).map((text) => text(null))]) {
        if (locale === 'en') expect(label).not.toMatch(PORTUGUESE);
        else expect(label.startsWith('Não ')).toBe(true);
      }
    }
  });
});
