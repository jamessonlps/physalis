import type { ChatDocActionKind, ChatStructureActionKind, DocListState, Locale } from '@physalis/contracts';

type Target = string | null;

export interface ToolLabelTexts {
  readonly search: (query: Target) => string;
  readonly readItem: (ref: Target) => string;
  readonly listTasks: string;
  readonly getContext: (ref: Target) => string;
  readonly proposeTasks: string;
  readonly currentTime: string;
  readonly calculateDates: (items: number | null) => string;
  readonly session: string;
  readonly lists: (query: Target) => string;
  readonly updateTask: (ref: Target) => string;
  readonly attachFile: (input: { readonly fileRef: string; readonly ref: string } | null) => string;
  readonly editDoc: (ref: Target) => string;
  readonly docAction: Readonly<Record<ChatDocActionKind, (ref: Target) => string>>;
  readonly listDocs: (state: DocListState | null) => string;
  readonly listHierarchy: string;
  readonly createFolder: (name: Target) => string;
  readonly createList: (name: Target) => string;
  readonly moveFolder: string;
  readonly moveList: string;
  readonly moveDoc: (ref: Target) => string;
  readonly reorderSpace: string;
  readonly linkDoc: (input: { readonly docRef: string; readonly ref: string } | null) => string;
  readonly unlinkDoc: (input: { readonly docRef: string; readonly ref: string } | null) => string;
  readonly notUpdated: (ref: Target) => string;
  readonly notAttached: (input: { readonly fileRef: string; readonly ref: string } | null) => string;
  readonly notEditedDoc: (ref: Target) => string;
  readonly notDocAction: Readonly<Record<ChatDocActionKind, (ref: Target) => string>>;
  readonly notStructure: Readonly<Record<ChatStructureActionKind, string>>;
  readonly notLinked: (docRef: Target) => string;
  readonly notUnlinked: (docRef: Target) => string;
  readonly nothingChangedIn: (ref: string) => string;
  readonly nothingChanged: (label: string) => string;
  readonly alreadyAttached: (ref: string) => string;
  readonly turnedOff: (label: string) => string;
}

const lowerFirst = (text: string): string => `${text.charAt(0).toLowerCase()}${text.slice(1)}`;

export const TOOL_LABELS: Readonly<Record<Locale, ToolLabelTexts>> = {
  en: {
    search: (query) => (query === null ? 'Searched tasks and docs' : `Searched tasks and docs for "${query}"`),
    readItem: (ref) => `Read ${ref ?? 'an item'}`,
    listTasks: 'Listed tasks',
    getContext: (ref) => `Read the context of ${ref ?? 'an item'}`,
    proposeTasks: 'Proposed tasks',
    currentTime: 'Checked the date and time',
    calculateDates: (items) => (items === null ? 'Calculated dates' : items === 1 ? 'Calculated 1 date' : `Calculated ${String(items)} dates`),
    session: 'Viewed the open page',
    lists: (query) => (query === null ? 'Checked the lists' : `Searched lists: “${query}”`),
    updateTask: (ref) => `Edited ${ref ?? 'a task'}`,
    attachFile: (input) => (input === null ? 'Attached a file' : `Attached ${input.fileRef} to ${input.ref}`),
    editDoc: (ref) => `Edited ${ref ?? 'a doc'}`,
    docAction: {
      archive: (ref) => `Archived ${ref ?? 'a doc'}`,
      delete: (ref) => `Moved ${ref ?? 'a doc'} to Trash`,
      restore: (ref) => `Restored ${ref ?? 'a doc'}`,
      restore_from_trash: (ref) => `Restored ${ref ?? 'a doc'} from Trash`,
    },
    listDocs: (state) => (state === 'archived' ? 'Checked the archived docs' : state === 'trash' ? 'Checked the docs in Trash' : 'Checked the docs'),
    listHierarchy: 'Checked spaces, folders and lists',
    createFolder: (name) => (name === null ? 'Created a folder' : `Created folder “${name}”`),
    createList: (name) => (name === null ? 'Created a list' : `Created list “${name}”`),
    moveFolder: 'Moved a folder',
    moveList: 'Moved a list',
    moveDoc: (ref) => (ref === null ? 'Moved a doc' : `Moved doc ${ref}`),
    reorderSpace: 'Reordered a space',
    linkDoc: (input) => (input === null ? 'Linked a doc to a task' : `Linked ${input.docRef} to ${input.ref}`),
    unlinkDoc: (input) => (input === null ? 'Unlinked a doc from a task' : `Unlinked ${input.docRef} from ${input.ref}`),
    notUpdated: (ref) => `Didn't edit ${ref ?? 'a task'}`,
    notAttached: (input) => (input === null ? "Didn't attach a file" : `Didn't attach ${input.fileRef} to ${input.ref}`),
    notEditedDoc: (ref) => `Didn't edit ${ref ?? 'a doc'}`,
    notDocAction: {
      archive: (ref) => `Didn't archive ${ref ?? 'a doc'}`,
      delete: (ref) => `Didn't move ${ref ?? 'a doc'} to Trash`,
      restore: (ref) => `Didn't restore ${ref ?? 'a doc'}`,
      restore_from_trash: (ref) => `Didn't restore ${ref ?? 'a doc'} from Trash`,
    },
    notStructure: {
      create_folder: "Didn't create the folder",
      create_list: "Didn't create the list",
      move_folder: "Didn't move the folder",
      move_list: "Didn't move the list",
      move_doc: "Didn't move the doc",
      reorder_space: "Didn't reorder the space",
    },
    notLinked: (docRef) => `Didn't link ${docRef ?? 'the doc'}`,
    notUnlinked: (docRef) => `Didn't unlink ${docRef ?? 'the doc'}`,
    nothingChangedIn: (ref) => `Nothing changed in ${ref}`,
    nothingChanged: (label) => `Nothing changed: ${lowerFirst(label)}`,
    alreadyAttached: (ref) => `Already attached to ${ref}`,
    turnedOff: (label) => `Turned off in Settings › AI: ${lowerFirst(label)}`,
  },
  'pt-BR': {
    search: (query) => (query === null ? 'Buscou em tarefas e docs' : `Buscou "${query}" em tarefas e docs`),
    readItem: (ref) => `Leu ${ref ?? 'um item'}`,
    listTasks: 'Listou tarefas',
    getContext: (ref) => `Leu o contexto de ${ref ?? 'um item'}`,
    proposeTasks: 'Propôs tarefas',
    currentTime: 'Consultou a data e a hora',
    calculateDates: (items) => (items === null ? 'Calculou datas' : items === 1 ? 'Calculou 1 data' : `Calculou ${String(items)} datas`),
    session: 'Viu a página aberta',
    lists: (query) => (query === null ? 'Consultou as listas' : `Procurou listas: “${query}”`),
    updateTask: (ref) => `Editou ${ref ?? 'uma tarefa'}`,
    attachFile: (input) => (input === null ? 'Anexou um arquivo' : `Anexou ${input.fileRef} em ${input.ref}`),
    editDoc: (ref) => `Editou ${ref ?? 'um doc'}`,
    docAction: {
      archive: (ref) => `Arquivou ${ref ?? 'um doc'}`,
      delete: (ref) => `Mandou para a Lixeira ${ref ?? 'um doc'}`,
      restore: (ref) => `Restaurou ${ref ?? 'um doc'}`,
      restore_from_trash: (ref) => `Restaurou da Lixeira ${ref ?? 'um doc'}`,
    },
    listDocs: (state) => (state === 'archived' ? 'Consultou os docs arquivados' : state === 'trash' ? 'Consultou os docs da Lixeira' : 'Consultou os docs'),
    listHierarchy: 'Consultou os espaços, as pastas e as listas',
    createFolder: (name) => (name === null ? 'Criou uma pasta' : `Criou a pasta “${name}”`),
    createList: (name) => (name === null ? 'Criou uma lista' : `Criou a lista “${name}”`),
    moveFolder: 'Moveu uma pasta',
    moveList: 'Moveu uma lista',
    moveDoc: (ref) => (ref === null ? 'Moveu um doc' : `Moveu o doc ${ref}`),
    reorderSpace: 'Reordenou um espaço',
    linkDoc: (input) => (input === null ? 'Ligou um doc a uma tarefa' : `Ligou ${input.docRef} a ${input.ref}`),
    unlinkDoc: (input) => (input === null ? 'Desligou um doc de uma tarefa' : `Desligou ${input.docRef} de ${input.ref}`),
    notUpdated: (ref) => `Não editou ${ref ?? 'uma tarefa'}`,
    notAttached: (input) => (input === null ? 'Não anexou um arquivo' : `Não anexou ${input.fileRef} em ${input.ref}`),
    notEditedDoc: (ref) => `Não editou ${ref ?? 'um doc'}`,
    notDocAction: {
      archive: (ref) => `Não arquivou ${ref ?? 'um doc'}`,
      delete: (ref) => `Não mandou para a Lixeira ${ref ?? 'um doc'}`,
      restore: (ref) => `Não restaurou ${ref ?? 'um doc'}`,
      restore_from_trash: (ref) => `Não restaurou da Lixeira ${ref ?? 'um doc'}`,
    },
    notStructure: {
      create_folder: 'Não criou a pasta',
      create_list: 'Não criou a lista',
      move_folder: 'Não moveu a pasta',
      move_list: 'Não moveu a lista',
      move_doc: 'Não moveu o doc',
      reorder_space: 'Não reordenou o espaço',
    },
    notLinked: (docRef) => (docRef === null ? 'Não ligou o doc' : `Não ligou o doc ${docRef}`),
    notUnlinked: (docRef) => (docRef === null ? 'Não desligou o doc' : `Não desligou o doc ${docRef}`),
    nothingChangedIn: (ref) => `Nada mudou em ${ref}`,
    nothingChanged: (label) => `Nada mudou: ${lowerFirst(label)}`,
    alreadyAttached: (ref) => `Já estava anexado em ${ref}`,
    turnedOff: (label) => `Desligado em Configurações › IA: ${lowerFirst(label)}`,
  },
};
