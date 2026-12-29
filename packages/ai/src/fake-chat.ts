import type { LanguageModelV4CallOptions, LanguageModelV4Prompt, LanguageModelV4StreamPart, LanguageModelV4Usage } from '@ai-sdk/provider';
import { CALC_ITEMS_MAX } from './chat-dates.ts';
import { CHAT_SYSTEM_HEADER } from './chat-prompt.ts';

const CONTEXT_MARK = '\n\nContext attached by the person';
const REF = /\b(?:TASK|DOC|FILE)-[1-9]\d*\b/;
const SOURCE_NUMBER = /<source n="(\d+)"/g;
const SEARCH_QUERY_MAX = 200;
const CITED_MAX = 3;
const LIST_BLOCK = /<source n="\d+" type="list" id="([0-9a-f-]{36})">/;
const FILE_BLOCK = /<source n="\d+" ref="(FILE-[1-9]\d*)" type="file">/g;
const PENDING_PROPOSAL = /\[Brain proposal ([0-9a-f-]{36}), pending\b/g;
const PROPOSAL_FILES_MAX = 10;
const TOMORROW = /\btomorrow\b/i;
const SESSION_LIST = /list id: ([0-9a-f-]{36})/i;
const NOW_DATE = /^Now: [^(]*\((\d{4}-\d{2}-\d{2})T/;
const RESULT_ISO = /\((\d{4}-\d{2}-\d{2})\)$/gm;
const PROPOSAL_TASKS_MAX = 20;
const REVISION = /Revision: (\d+)/;

const HOLD = /wait until stopped/i;
const INVENTED = /made-up source/i;
const PROPOSE = /\bcreate tasks\b/i;
const TODAY_QUESTION = /\bwhat day is (?:it today|it|today)\b/i;
const EDIT = /\bchange (TASK-[1-9]\d*) to (.+)/i;
const DOC_REPLACE = /\breplace\s+"([^"]*)"\s+with\s+"([^"]*)"\s+in\s+(?:doc\s+)?(DOC-[1-9]\d*)/i;
const DOC_DELETE = /\bdelete\s+"([^"]*)"\s+(?:from|in)\s+(?:doc\s+)?(DOC-[1-9]\d*)/i;
const DOC_ARCHIVE = /\barchive (DOC-[1-9]\d*)/i;
const DOC_TRASH = /\bmove (DOC-[1-9]\d*) to (?:the )?trash/i;
const DOC_RESTORE_TRASH = /\brestore (DOC-[1-9]\d*) from (?:the )?trash/i;
const DOC_RESTORE = /\brestore (DOC-[1-9]\d*)/i;
const DOC_LINK = /\blink (?:the )?doc (DOC-[1-9]\d*) to (?:the )?task (TASK-[1-9]\d*)/i;
const DOC_UNLINK = /\bunlink (?:the )?doc (DOC-[1-9]\d*) from (?:the )?task (TASK-[1-9]\d*)/i;

interface FakeReplies {
  readonly task: (number: number) => string;
  readonly deadline: string;
  readonly proposed: (count: number) => string;
  readonly changed: (ref: string) => string;
  readonly notChanged: (ref: string, why: string) => string;
  readonly notFound: (ref: string) => string;
  readonly edited: (ref: string) => string;
  readonly notEdited: (ref: string, why: string) => string;
  readonly done: (ref: string) => string;
  readonly nothingDone: (ref: string, why: string) => string;
  readonly linked: (docRef: string, ref: string) => string;
  readonly unlinked: (docRef: string, ref: string) => string;
  readonly doneNamed: (name: string) => string;
  readonly nothingDoneNamed: (name: string, why: string) => string;
  readonly namesNotFound: (name: string, place: string) => string;
  readonly today: (iso: string) => string;
}

const REPLIES: FakeReplies = {
  task: (number) => `Task ${String(number)}`,
  deadline: 'Due date',
  proposed: (count) => `I proposed ${String(count)} ${count === 1 ? 'task' : 'tasks'}. Check and accept ${count === 1 ? 'it' : 'them'} in the conversation.`,
  changed: (ref) => `I changed ${ref}.`,
  notChanged: (ref, why) => `I did not change ${ref}: ${why}`,
  notFound: (ref) => `I did not find ${ref}.`,
  edited: (ref) => `I edited ${ref}.`,
  notEdited: (ref, why) => `I did not edit ${ref}: ${why}`,
  done: (ref) => `Done in ${ref}.`,
  nothingDone: (ref, why) => `I did nothing in ${ref}: ${why}`,
  linked: (docRef, ref) => `I linked ${docRef} to ${ref}.`,
  unlinked: (docRef, ref) => `I unlinked ${docRef} from ${ref}.`,
  doneNamed: (name) => `Done in "${name}".`,
  nothingDoneNamed: (name, why) => `I did nothing in "${name}": ${why}`,
  namesNotFound: (name, place) => `I did not find "${name}" or "${place}".`,
  today: (iso) => {
    const date = new Date(`${iso}T00:00:00Z`);
    const weekday = date.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
    return `Today is ${weekday}, ${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}.`;
  },
};

type DocLinkTool = 'link_doc' | 'unlink_doc';
type DocActionTool = 'archive_doc' | 'delete_doc' | 'restore_doc' | 'restore_doc_from_trash';
type StructureTool = 'create_folder' | 'move_list' | 'move_doc' | 'move_folder' | 'reorder_space';
const STRUCTURE_PATTERNS: readonly (readonly [RegExp, StructureTool])[] = [
  [/\bcreate (?:the )?folder "([^"]+)" in "([^"]+)"/i, 'create_folder'],
  [/\bmove (?:the )?list "([^"]+)" to "([^"]+)"/i, 'move_list'],
  [/\bmove (?:the )?doc "([^"]+)" to "([^"]+)"/i, 'move_doc'],
  [/\bmove (?:the )?folder "([^"]+)" to "([^"]+)"/i, 'move_folder'],
  [/\breorder (?:the )?space "([^"]+)" (?:to )?after "([^"]+)"/i, 'reorder_space'],
];
const TREE_LINE = /^- (space|folder|list) "([^"]*)" \(id ([0-9a-f-]{36})(?:, space ([0-9a-f-]{36}))?\)/gm;
const DOC_LINE = /^- (DOC-[1-9]\d*): "([^"]*)"/gm;

export function fakeProposalTitles(question: string): string[] {
  const defaults = [1, 2, 3].map(REPLIES.task);
  const colon = question.indexOf(':');
  if (colon === -1) return defaults;
  const titles = question
    .slice(colon + 1)
    .split(';')
    .map((title) => title.trim())
    .filter((title) => title !== '');
  return titles.length === 0 ? defaults : titles.slice(0, PROPOSAL_TASKS_MAX);
}

export function isChatPrompt(system: string): boolean {
  return system.startsWith(CHAT_SYSTEM_HEADER);
}

function messageText(message: LanguageModelV4Prompt[number]): string {
  if (message.role === 'system') return message.content;
  return message.content
    .map((part) => {
      if (part.type === 'text') return part.text;
      if (part.type !== 'tool-result') return '';
      return part.output.type === 'text' ? part.output.value : JSON.stringify(part.output);
    })
    .join('');
}

export type FakeChatStep =
  | {
      readonly kind: 'tool';
      readonly toolCallId: string;
      readonly toolName:
        | 'search'
        | 'read_item'
        | 'propose_tasks'
        | 'get_current_time'
        | 'calculate_dates'
        | 'get_session'
        | 'update_task'
        | 'edit_doc'
        | 'list_hierarchy'
        | 'list_docs'
        | DocLinkTool
        | DocActionTool
        | StructureTool;
      readonly input: string;
    }
  | { readonly kind: 'text'; readonly text: string; readonly hold: boolean };

function resultsOf(messages: LanguageModelV4Prompt): Map<string, string> {
  const results = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== 'tool') continue;
    for (const part of message.content) {
      if (part.type === 'tool-result') results.set(part.toolName, part.output.type === 'text' ? part.output.value : JSON.stringify(part.output));
    }
  }
  return results;
}

function resultText(results: ReadonlyMap<string, string>, toolName: string): string {
  return results.get(toolName) ?? '';
}

function withoutTomorrow(title: string): string {
  const stripped = title.replace(/\s*\btomorrow\b\s*/gi, ' ').trim();
  return stripped === '' ? title : stripped;
}

function calculatedDates(result: string): string[] {
  const lines = result.split('\n').slice(1).join('\n');
  return [...lines.matchAll(RESULT_ISO)].map((match) => String(match[1]));
}

function proposalStep(prompt: LanguageModelV4Prompt, lastUser: number, userText: string, question: string): FakeChatStep {
  const results = resultsOf(prompt.slice(lastUser + 1));
  const toolCallId = `fake-call-${String(results.size + 1)}`;
  if (results.has('propose_tasks')) return { kind: 'text', text: REPLIES.proposed(fakeProposalTitles(question).length), hold: false };
  const contextList = LIST_BLOCK.exec(userText)?.[1];
  if (contextList === undefined && !results.has('get_session')) return { kind: 'tool', toolCallId, toolName: 'get_session', input: '{}' };
  const titles = fakeProposalTitles(question);
  const tomorrow = titles.flatMap((title, index) => (TOMORROW.test(title) ? [index] : [])).slice(0, CALC_ITEMS_MAX);
  if (tomorrow.length > 0 && !results.has('calculate_dates')) {
    const items = tomorrow.map((index) => ({ label: REPLIES.task(index + 1), steps: [{ op: 'add', unit: 'day', amount: 1 }] }));
    return { kind: 'tool', toolCallId, toolName: 'calculate_dates', input: JSON.stringify({ items }) };
  }
  const dates = calculatedDates(resultText(results, 'calculate_dates'));
  const listId = contextList ?? SESSION_LIST.exec(resultText(results, 'get_session'))?.[1];
  const fileRefs = [...new Set([...userText.matchAll(FILE_BLOCK)].map((match) => String(match[1])))].slice(0, PROPOSAL_FILES_MAX);
  const tasks = titles.map((title, index) => {
    const date = dates[tomorrow.indexOf(index)];
    const task = date === undefined ? { title } : { title: withoutTomorrow(title), dueDate: date };
    return index === 0 && fileRefs.length > 0 ? { ...task, fileRefs } : task;
  });
  const earlier = prompt.slice(0, lastUser).filter((message) => message.role === 'assistant').map(messageText).join('\n');
  const replaces = [...earlier.matchAll(PENDING_PROPOSAL)].at(-1)?.[1];
  const input = { ...(listId === undefined ? {} : { listId }), ...(replaces === undefined ? {} : { replacesProposalId: replaces }), tasks };
  return { kind: 'tool', toolCallId, toolName: 'propose_tasks', input: JSON.stringify(input) };
}

function editStep(prompt: LanguageModelV4Prompt, lastUser: number, ref: string, target: string): FakeChatStep {
  const results = resultsOf(prompt.slice(lastUser + 1));
  const toolCallId = `fake-call-${String(results.size + 1)}`;
  const edited = results.get('update_task');
  if (edited !== undefined) return { kind: 'text', text: edited.startsWith('Edited ') ? REPLIES.changed(ref) : REPLIES.notChanged(ref, edited), hold: false };
  if (!results.has('read_item')) return { kind: 'tool', toolCallId, toolName: 'read_item', input: JSON.stringify({ ref }) };
  const revision = REVISION.exec(resultText(results, 'read_item'))?.[1];
  if (revision === undefined) return { kind: 'text', text: REPLIES.notFound(ref), hold: false };
  const tomorrow = TOMORROW.test(target);
  if (tomorrow && !results.has('calculate_dates')) {
    return { kind: 'tool', toolCallId, toolName: 'calculate_dates', input: JSON.stringify({ items: [{ label: REPLIES.deadline, steps: [{ op: 'add', unit: 'day', amount: 1 }] }] }) };
  }
  const changes = tomorrow ? { dueDate: calculatedDates(resultText(results, 'calculate_dates'))[0] } : { status: target };
  return { kind: 'tool', toolCallId, toolName: 'update_task', input: JSON.stringify({ ref, expectedRevision: Number(revision), changes }) };
}

interface DocEditTarget {
  readonly ref: string;
  readonly oldText: string;
  readonly newText: string;
}

function docEditTarget(question: string): DocEditTarget | null {
  const replace = DOC_REPLACE.exec(question);
  if (replace !== null) return { ref: String(replace[3]).toUpperCase(), oldText: String(replace[1]), newText: String(replace[2]) };
  const remove = DOC_DELETE.exec(question);
  if (remove !== null) return { ref: String(remove[2]).toUpperCase(), oldText: String(remove[1]), newText: '' };
  return null;
}

function docEditStep(prompt: LanguageModelV4Prompt, lastUser: number, target: DocEditTarget): FakeChatStep {
  const results = resultsOf(prompt.slice(lastUser + 1));
  const toolCallId = `fake-call-${String(results.size + 1)}`;
  const edited = results.get('edit_doc');
  if (edited !== undefined) {
    if (!edited.startsWith('Sent the edit ')) return { kind: 'text', text: REPLIES.notEdited(target.ref, edited), hold: false };
    const seen = prompt.map(messageText).join('\n');
    const numbers = [...new Set([...seen.matchAll(SOURCE_NUMBER)].map((match) => match[1]))].slice(0, CITED_MAX);
    const citations = numbers.map((n) => ` [${String(n)}]`).join('');
    return { kind: 'text', text: `${REPLIES.edited(target.ref)}${citations}`, hold: false };
  }
  if (!results.has('read_item')) return { kind: 'tool', toolCallId, toolName: 'read_item', input: JSON.stringify({ ref: target.ref }) };
  const readResult = resultText(results, 'read_item');
  if (!readResult.includes('<source')) return { kind: 'text', text: REPLIES.notFound(target.ref), hold: false };
  return { kind: 'tool', toolCallId, toolName: 'edit_doc', input: JSON.stringify({ ref: target.ref, edits: [{ oldText: target.oldText, newText: target.newText }] }) };
}

interface DocActionTarget {
  readonly tool: DocActionTool;
  readonly ref: string;
}

function docActionTarget(question: string): DocActionTarget | null {
  const patterns: readonly (readonly [RegExp, DocActionTool])[] = [
    [DOC_RESTORE_TRASH, 'restore_doc_from_trash'],
    [DOC_TRASH, 'delete_doc'],
    [DOC_ARCHIVE, 'archive_doc'],
    [DOC_RESTORE, 'restore_doc'],
  ];
  for (const [pattern, tool] of patterns) {
    const match = pattern.exec(question);
    if (match !== null) return { tool, ref: String(match[1]).toUpperCase() };
  }
  return null;
}

function docActionStep(prompt: LanguageModelV4Prompt, lastUser: number, target: DocActionTarget): FakeChatStep {
  const results = resultsOf(prompt.slice(lastUser + 1));
  const done = results.get(target.tool);
  if (done === undefined) return { kind: 'tool', toolCallId: 'fake-call-1', toolName: target.tool, input: JSON.stringify({ ref: target.ref }) };
  return { kind: 'text', text: done.startsWith(target.ref) ? REPLIES.done(target.ref) : REPLIES.nothingDone(target.ref, done), hold: false };
}

interface DocLinkTarget {
  readonly tool: DocLinkTool;
  readonly ref: string;
  readonly docRef: string;
}

function docLinkTarget(question: string): DocLinkTarget | null {
  const unlink = DOC_UNLINK.exec(question);
  if (unlink !== null) return { tool: 'unlink_doc', docRef: String(unlink[1]).toUpperCase(), ref: String(unlink[2]).toUpperCase() };
  const link = DOC_LINK.exec(question);
  return link === null ? null : { tool: 'link_doc', docRef: String(link[1]).toUpperCase(), ref: String(link[2]).toUpperCase() };
}

function docLinkStep(prompt: LanguageModelV4Prompt, lastUser: number, target: DocLinkTarget): FakeChatStep {
  const results = resultsOf(prompt.slice(lastUser + 1));
  const done = results.get(target.tool);
  if (done === undefined) return { kind: 'tool', toolCallId: 'fake-call-1', toolName: target.tool, input: JSON.stringify({ ref: target.ref, docRef: target.docRef }) };
  const linking = target.tool === 'link_doc';
  if (!done.startsWith(linking ? 'Linked ' : 'Unlinked ')) return { kind: 'text', text: REPLIES.nothingDone(target.ref, done), hold: false };
  return { kind: 'text', text: (linking ? REPLIES.linked : REPLIES.unlinked)(target.docRef, target.ref), hold: false };
}

interface FakeTreeNode {
  readonly kind: 'space' | 'folder' | 'list';
  readonly id: string;
  readonly spaceId: string;
  readonly name: string;
}

function treeNodes(text: string): FakeTreeNode[] {
  return [...text.matchAll(TREE_LINE)].map((match) => {
    const kind = match[1] === 'folder' ? 'folder' : match[1] === 'list' ? 'list' : 'space';
    const id = String(match[3]);
    return { kind, id, spaceId: match[4] ?? id, name: String(match[2]).replace(/^.* › /u, '') };
  });
}

function structureInput(tool: StructureTool, name: string, place: string, tree: readonly FakeTreeNode[], docRef: string | null): Record<string, unknown> | null {
  const node = (kinds: readonly FakeTreeNode['kind'][], wanted: string) => tree.find((each) => kinds.includes(each.kind) && each.name === wanted);
  const target = node(tool === 'move_doc' ? ['space', 'folder', 'list'] : ['space', 'folder'], place);
  if (target === undefined) return null;
  const parent = target.kind === 'space' ? null : target.id;
  switch (tool) {
    case 'create_folder':
      return { name, spaceId: target.spaceId, parentFolderId: parent };
    case 'move_doc':
      return docRef === null ? null : { doc: docRef, location: { kind: target.kind, id: target.id } };
    case 'reorder_space': {
      const space = node(['space'], name);
      return space === undefined ? null : { spaceId: space.id, beforeSpaceId: target.id };
    }
    case 'move_list': {
      const list = node(['list'], name);
      return list === undefined ? null : { listId: list.id, spaceId: target.spaceId, folderId: parent };
    }
    case 'move_folder': {
      const folder = node(['folder'], name);
      return folder === undefined ? null : { folderId: folder.id, spaceId: target.spaceId, parentFolderId: parent };
    }
  }
}

function structureStep(prompt: LanguageModelV4Prompt, lastUser: number, target: StructureTarget): FakeChatStep {
  const { tool, name, place } = target;
  const results = resultsOf(prompt.slice(lastUser + 1));
  const toolCallId = `fake-call-${String(results.size + 1)}`;
  const done = results.get(tool);
  if (done !== undefined) return { kind: 'text', text: done.startsWith(`"${name}"`) ? REPLIES.doneNamed(name) : REPLIES.nothingDoneNamed(name, done), hold: false };
  if (!results.has('list_hierarchy')) return { kind: 'tool', toolCallId, toolName: 'list_hierarchy', input: '{}' };
  if (tool === 'move_doc' && !results.has('list_docs')) return { kind: 'tool', toolCallId, toolName: 'list_docs', input: JSON.stringify({ query: name }) };
  const docRef = [...resultText(results, 'list_docs').matchAll(DOC_LINE)].find((match) => match[2] === name)?.[1] ?? null;
  const input = structureInput(tool, name, place, treeNodes(resultText(results, 'list_hierarchy')), docRef);
  if (input === null) return { kind: 'text', text: REPLIES.namesNotFound(name, place), hold: false };
  return { kind: 'tool', toolCallId, toolName: tool, input: JSON.stringify(input) };
}

interface StructureTarget {
  readonly tool: StructureTool;
  readonly name: string;
  readonly place: string;
}

function structureTarget(question: string): StructureTarget | null {
  for (const [pattern, tool] of STRUCTURE_PATTERNS) {
    const match = pattern.exec(question);
    if (match !== null) return { tool, name: String(match[1]), place: String(match[2]) };
  }
  return null;
}

export function fakeChatStep(prompt: LanguageModelV4Prompt, answer: (question: string) => string): FakeChatStep {
  const lastUser = prompt.findLastIndex((message) => message.role === 'user');
  const userText = prompt.slice(lastUser, lastUser + 1).map(messageText).join('');
  const question = userText.split(CONTEXT_MARK, 1).join('').trim();
  if (PROPOSE.test(question)) return proposalStep(prompt, lastUser, userText, question);
  const edit = EDIT.exec(question);
  if (edit !== null) return editStep(prompt, lastUser, String(edit[1]), String(edit[2]).replace(/[.!?]+$/, '').trim());
  const docEdit = docEditTarget(question);
  if (docEdit !== null) return docEditStep(prompt, lastUser, docEdit);
  const docLink = docLinkTarget(question);
  if (docLink !== null) return docLinkStep(prompt, lastUser, docLink);
  const docAction = docActionTarget(question);
  if (docAction !== null) return docActionStep(prompt, lastUser, docAction);
  const structure = structureTarget(question);
  if (structure !== null) return structureStep(prompt, lastUser, structure);
  const results = resultsOf(prompt.slice(lastUser + 1));
  if (TODAY_QUESTION.test(question)) {
    const now = NOW_DATE.exec(resultText(results, 'get_current_time'));
    if (now === null) return { kind: 'tool', toolCallId: 'fake-call-1', toolName: 'get_current_time', input: '{}' };
    return { kind: 'text', text: REPLIES.today(String(now[1])), hold: false };
  }
  if (results.size === 0) {
    const ref = REF.exec(question);
    const toolCallId = 'fake-call-1';
    if (ref !== null) return { kind: 'tool', toolCallId, toolName: 'read_item', input: JSON.stringify({ ref: ref[0] }) };
    return { kind: 'tool', toolCallId, toolName: 'search', input: JSON.stringify({ query: question.slice(0, SEARCH_QUERY_MAX) }) };
  }
  const seen = prompt.map(messageText).join('\n');
  const numbers = [...new Set([...seen.matchAll(SOURCE_NUMBER)].map((match) => match[1]))].slice(0, CITED_MAX);
  const citations = numbers.map((n) => ` [${String(n)}]`).join('');
  const invented = INVENTED.test(question) ? ' [99] TASK-999999' : '';
  return { kind: 'text', text: `${answer(question)}${citations}${invented}`, hold: HOLD.test(question) };
}

export interface FakeChatTools {
  readonly answer: (question: string) => string;
  readonly chunks: (text: string) => string[];
  readonly usage: (outputCharacters: number) => LanguageModelV4Usage;
}

const TOOL_CALLS = { unified: 'tool-calls', raw: 'tool_calls' } as const;
const STOP = { unified: 'stop', raw: 'stop' } as const;

export function fakeChatParts(options: LanguageModelV4CallOptions, tools: FakeChatTools): { readonly parts: LanguageModelV4StreamPart[]; readonly hold: boolean } {
  const step = fakeChatStep(options.prompt, tools.answer);
  if (step.kind === 'tool') {
    return {
      parts: [
        { type: 'stream-start', warnings: [] },
        { type: 'tool-call', toolCallId: step.toolCallId, toolName: step.toolName, input: step.input },
        { type: 'finish', usage: tools.usage(step.input.length), finishReason: TOOL_CALLS },
      ],
      hold: false,
    };
  }
  const deltas = tools.chunks(step.text).map((delta): LanguageModelV4StreamPart => ({ type: 'text-delta', id: 'text-0', delta }));
  const start: LanguageModelV4StreamPart[] = [
    { type: 'stream-start', warnings: [] },
    { type: 'text-start', id: 'text-0' },
  ];
  if (step.hold) return { parts: [...start, ...deltas.slice(0, 1)], hold: true };
  return {
    parts: [...start, ...deltas, { type: 'text-end', id: 'text-0' }, { type: 'finish', usage: tools.usage(step.text.length), finishReason: STOP }],
    hold: false,
  };
}
