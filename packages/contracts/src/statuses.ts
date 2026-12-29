import './zod-runtime.ts';
import { z } from 'zod';
import { StatusGroup } from './enums.ts';
import { ListId, StatusId } from './ids.ts';
import { DEFAULT_LOCALE, type Locale } from './locale.ts';
import { HierarchyStatus } from './reads.ts';
import { CategoryColor } from './tags.ts';

export const STATUS_NAME_MAX = 50;
export const STATUSES_PER_LIST_MAX = 30;

export const STATUS_ERROR_CODES = {
  nameTaken: 'name_taken',
  statusLimit: 'status_limit',
  lastInGroup: 'last_in_group',
  destinationRequired: 'destination_required',
  destinationIsSource: 'destination_is_source',
  statusOutsideList: 'status_outside_list',
  unknownTemplate: 'unknown_template',
  sameList: 'same_list',
  statusMapping: 'status_mapping',
  emptyChanges: 'empty_changes',
} as const;

export const StatusName = z.string().trim().min(1).max(STATUS_NAME_MAX);

export const ListStatus = HierarchyStatus;
export type ListStatus = z.infer<typeof ListStatus>;

export const ListStatusUsage = ListStatus.extend({ taskCount: z.int().min(0), archivedCount: z.int().min(0) });
export type ListStatusUsage = z.infer<typeof ListStatusUsage>;

export const ListStatusesOutput = z.object({ items: z.array(ListStatusUsage) });
export type ListStatusesOutput = z.infer<typeof ListStatusesOutput>;

export const CreateStatusInput = z.object({ name: StatusName, color: CategoryColor, group: StatusGroup });
export type CreateStatusInput = z.input<typeof CreateStatusInput>;
export type ParsedCreateStatusInput = z.output<typeof CreateStatusInput>;
export const CreateStatusResponse = ListStatus;
export type CreateStatusResponse = ListStatus;

export const UpdateStatusFields = z.object({ name: StatusName.optional(), color: CategoryColor.optional(), group: StatusGroup.optional() });
export type UpdateStatusFields = z.input<typeof UpdateStatusFields>;

export function hasStatusChanges(value: { name?: string | undefined; color?: string | undefined; group?: string | undefined }): boolean {
  return value.name !== undefined || value.color !== undefined || value.group !== undefined;
}

export const UpdateStatusInput = UpdateStatusFields.refine(hasStatusChanges, { error: 'Provide name, color, or group.' });
export type UpdateStatusInput = z.input<typeof UpdateStatusInput>;
export const UpdateStatusResponse = ListStatus;
export type UpdateStatusResponse = ListStatus;

export const ReorderStatusInput = z.object({ beforeStatusId: StatusId.nullable(), afterStatusId: StatusId.nullable() });
export type ReorderStatusInput = z.input<typeof ReorderStatusInput>;
export const ReorderStatusResponse = ListStatus;
export type ReorderStatusResponse = ListStatus;

export const DeleteStatusQuery = z.object({ targetStatusId: StatusId.optional() });
export type DeleteStatusQuery = z.input<typeof DeleteStatusQuery>;

export const DeleteStatusResponse = z.object({ id: StatusId, movedCount: z.int().min(0) });
export type DeleteStatusResponse = z.infer<typeof DeleteStatusResponse>;

export const StatusTemplateEntry = z.object({ name: StatusName, color: CategoryColor, group: StatusGroup });
export type StatusTemplateEntry = z.infer<typeof StatusTemplateEntry>;

export const StatusTemplate = z.object({ id: z.string().min(1).max(STATUS_NAME_MAX), name: z.string().min(1), statuses: z.array(StatusTemplateEntry).min(1) });
export type StatusTemplate = z.infer<typeof StatusTemplate>;

export interface StatusTemplateDefinition {
  readonly id: string;
  readonly name: string;
  readonly statuses: readonly StatusTemplateEntry[];
}

const PT_STATUS_TEMPLATES = [
  {
    id: 'default',
    name: 'Padrão',
    statuses: [
      { name: 'Para fazer', color: 'gray', group: 'not_started' },
      { name: 'Em andamento', color: 'blue', group: 'active' },
      { name: 'Concluída', color: 'green', group: 'closed' },
    ],
  },
  {
    id: 'video',
    name: 'Conteúdo para vídeo',
    statuses: [
      { name: 'Ideia', color: 'gray', group: 'not_started' },
      { name: 'Roteiro', color: 'purple', group: 'active' },
      { name: 'Gravação', color: 'orange', group: 'active' },
      { name: 'Edição', color: 'yellow', group: 'active' },
      { name: 'Revisão', color: 'pink', group: 'active' },
      { name: 'Agendado', color: 'teal', group: 'active' },
      { name: 'Publicado', color: 'green', group: 'closed' },
    ],
  },
  {
    id: 'kanban',
    name: 'Kanban',
    statuses: [
      { name: 'Backlog', color: 'gray', group: 'not_started' },
      { name: 'Para fazer', color: 'brown', group: 'not_started' },
      { name: 'Em andamento', color: 'blue', group: 'active' },
      { name: 'Em revisão', color: 'purple', group: 'active' },
      { name: 'Concluída', color: 'green', group: 'closed' },
    ],
  },
] as const satisfies readonly StatusTemplateDefinition[];

export type StatusTemplateId = (typeof PT_STATUS_TEMPLATES)[number]['id'];

export const STATUS_TEMPLATES = [
  {
    id: 'default',
    name: 'Default',
    statuses: [
      { name: 'To do', color: 'gray', group: 'not_started' },
      { name: 'In progress', color: 'blue', group: 'active' },
      { name: 'Done', color: 'green', group: 'closed' },
    ],
  },
  {
    id: 'video',
    name: 'Video content',
    statuses: [
      { name: 'Idea', color: 'gray', group: 'not_started' },
      { name: 'Script', color: 'purple', group: 'active' },
      { name: 'Recording', color: 'orange', group: 'active' },
      { name: 'Editing', color: 'yellow', group: 'active' },
      { name: 'Review', color: 'pink', group: 'active' },
      { name: 'Scheduled', color: 'teal', group: 'active' },
      { name: 'Published', color: 'green', group: 'closed' },
    ],
  },
  {
    id: 'kanban',
    name: 'Kanban',
    statuses: [
      { name: 'Backlog', color: 'gray', group: 'not_started' },
      { name: 'To do', color: 'brown', group: 'not_started' },
      { name: 'In progress', color: 'blue', group: 'active' },
      { name: 'In review', color: 'purple', group: 'active' },
      { name: 'Done', color: 'green', group: 'closed' },
    ],
  },
] as const satisfies readonly StatusTemplateDefinition[];

export const STATUS_TEMPLATES_BY_LOCALE: Readonly<Record<Locale, readonly [StatusTemplateDefinition, ...StatusTemplateDefinition[]]>> = {
  en: STATUS_TEMPLATES,
  'pt-BR': PT_STATUS_TEMPLATES,
};

export function findStatusTemplate(id: string, locale: Locale = DEFAULT_LOCALE): StatusTemplateDefinition | undefined {
  return STATUS_TEMPLATES_BY_LOCALE[locale].find((template) => template.id === id);
}

export const StatusSource = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('template'), templateId: z.string().trim().min(1).max(STATUS_NAME_MAX) }),
  z.object({ kind: z.literal('list'), listId: ListId }),
]);
export type StatusSource = z.infer<typeof StatusSource>;

export const ReplaceStatusesInput = z.object({ source: StatusSource });
export type ReplaceStatusesInput = z.input<typeof ReplaceStatusesInput>;

export const ReplaceStatusesResponse = z.object({ items: z.array(ListStatus), movedCount: z.int().min(0) });
export type ReplaceStatusesResponse = z.infer<typeof ReplaceStatusesResponse>;
