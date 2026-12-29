import './zod-runtime.ts';
import { z } from 'zod';
import { FieldId, FieldOptionId, ListId } from './ids.ts';
import { CategoryColor } from './tags.ts';

export const FIELD_TYPES = ['text', 'number', 'date', 'dropdown'] as const;
export const FieldType = z.enum(FIELD_TYPES);
export type FieldType = z.infer<typeof FieldType>;

export const FIELD_NAME_MAX = 60;
export const FIELD_OPTION_LABEL_MAX = 40;
export const FIELD_OPTIONS_MAX = 50;
export const FIELD_LISTS_MAX = 200;

export const FieldName = z.string().trim().min(1).max(FIELD_NAME_MAX);

const FieldOptionLabel = z.string().trim().min(1).max(FIELD_OPTION_LABEL_MAX);

export const FieldOption = z.object({ id: FieldOptionId, label: z.string(), color: CategoryColor });
export type FieldOption = z.infer<typeof FieldOption>;

export const FieldDef = z.object({
  id: FieldId,
  name: z.string(),
  type: FieldType,
  options: z.array(FieldOption),
  listIds: z.array(ListId),
});
export type FieldDef = z.infer<typeof FieldDef>;

export const FieldUsage = FieldDef.extend({ taskCount: z.int().min(0) });
export type FieldUsage = z.infer<typeof FieldUsage>;

export const ListFieldsOutput = z.object({ items: z.array(FieldUsage) });
export type ListFieldsOutput = z.infer<typeof ListFieldsOutput>;

export const FieldOptionInput = z.object({ id: FieldOptionId.optional(), label: FieldOptionLabel, color: CategoryColor });
export type FieldOptionInput = z.input<typeof FieldOptionInput>;

export const CreateFieldInput = z.object({
  name: FieldName,
  type: FieldType,
  options: z.array(FieldOptionInput).max(FIELD_OPTIONS_MAX),
  listIds: z.array(ListId).max(FIELD_LISTS_MAX),
});
export type CreateFieldInput = z.input<typeof CreateFieldInput>;
export type ParsedCreateFieldInput = z.output<typeof CreateFieldInput>;

export const CreateFieldResponse = FieldDef;
export type CreateFieldResponse = FieldDef;

export const UpdateFieldInput = z.strictObject({
  name: FieldName.optional(),
  options: z.array(FieldOptionInput).max(FIELD_OPTIONS_MAX).optional(),
  listIds: z.array(ListId).max(FIELD_LISTS_MAX).optional(),
});
export type UpdateFieldInput = z.input<typeof UpdateFieldInput>;
export type ParsedUpdateFieldInput = z.output<typeof UpdateFieldInput>;

export const UpdateFieldResponse = FieldDef;
export type UpdateFieldResponse = FieldDef;

export const DeleteFieldResponse = z.object({ id: FieldId });
export type DeleteFieldResponse = z.infer<typeof DeleteFieldResponse>;

export const NATIVE_FIELD_NAMES: readonly string[] = [
  'title',
  'description',
  'status',
  'priority',
  'type',
  'task type',
  'estimate',
  'time estimate',
  'assignee',
  'assignees',
  'start',
  'start date',
  'due',
  'due date',
  'tags',
  'tag',
  'título',
  'descrição',
  'prioridade',
  'tipo',
  'tipo de tarefa',
  'estimativa',
  'estimativa de tempo',
  'responsável',
  'responsáveis',
  'início',
  'data de início',
  'vencimento',
  'data de vencimento',
  'etiquetas',
  'etiqueta',
];

function foldName(name: string): string {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
}

export function nativeFieldNameOf(name: string): string | null {
  const folded = foldName(name);
  return NATIVE_FIELD_NAMES.find((native) => foldName(native) === folded) ?? null;
}
