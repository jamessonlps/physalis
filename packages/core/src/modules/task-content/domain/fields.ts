import {
  CreateFieldInput,
  FieldId,
  FIELD_NAME_MAX,
  FIELD_OPTION_LABEL_MAX,
  nativeFieldNameOf,
  UpdateFieldInput,
  validation,
  type CategoryColor,
  type FieldOptionId,
  type FieldType,
  type ListId,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { normalizeText } from '../../../shared/domain/index.ts';

export const CREATE_FIELD_OPERATION = 'create_field';
export const UPDATE_FIELD_OPERATION = 'update_field';
export const DELETE_FIELD_OPERATION = 'delete_field';

export type NormalizedFieldOption = { readonly id: FieldOptionId | null; readonly label: string; readonly color: CategoryColor };

export type NormalizedCreateField = {
  readonly name: string;
  readonly type: FieldType;
  readonly options: readonly NormalizedFieldOption[];
  readonly listIds: readonly ListId[];
};
export type NormalizedUpdateField = {
  readonly fieldId: FieldId;
  readonly name: string | null;
  readonly options: readonly NormalizedFieldOption[] | null;
  readonly listIds: readonly ListId[] | null;
};
export type NormalizedDeleteField = { readonly fieldId: FieldId };

export function normalizeFieldName(name: string): string {
  const issues: ValidationIssue[] = [];
  const normalized = normalizeText(name, ['name'], FIELD_NAME_MAX, issues);
  if (issues.length === 0 && nativeFieldNameOf(normalized) !== null) issues.push({ path: ['name'], code: 'native_field_name' });
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return normalized;
}

export function optionPosition(index: number): string {
  return String(index).padStart(4, '0');
}

function uniqueListIds(listIds: readonly ListId[]): ListId[] {
  return [...new Set(listIds)];
}

type OptionInput = { readonly id?: FieldOptionId | undefined; readonly label: string; readonly color: CategoryColor };

function normalizeOptions(options: readonly OptionInput[], allowIds: boolean): NormalizedFieldOption[] {
  const issues: ValidationIssue[] = [];
  const seen = new Set<string>();
  const normalized = options.map((option, index): NormalizedFieldOption => {
    const id = option.id ?? null;
    if (id !== null && !allowIds) issues.push({ path: ['options', index, 'id'], code: 'unknown_option' });
    if (id !== null && allowIds) {
      if (seen.has(id)) issues.push({ path: ['options', index, 'id'], code: 'duplicate_option' });
      seen.add(id);
    }
    return { id, label: normalizeText(option.label, ['options', index, 'label'], FIELD_OPTION_LABEL_MAX, issues), color: option.color };
  });
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return normalized;
}

export function assertOptionsForType(type: FieldType, options: readonly unknown[]): void {
  if (type === 'dropdown' && options.length === 0) throw new DomainFailure(validation([{ path: ['options'], code: 'options_required' }]));
  if (type !== 'dropdown' && options.length > 0) throw new DomainFailure(validation([{ path: ['options'], code: 'options_not_allowed' }]));
}

export function normalizeCreateFieldInput(value: unknown): NormalizedCreateField {
  const parsed = parseOrFail(CreateFieldInput, value);
  const name = normalizeFieldName(parsed.name);
  assertOptionsForType(parsed.type, parsed.options);
  return { name, type: parsed.type, options: normalizeOptions(parsed.options, false), listIds: uniqueListIds(parsed.listIds) };
}

export function normalizeUpdateFieldInput(fieldId: unknown, value: unknown): NormalizedUpdateField {
  const id = parseOrFail(FieldId, fieldId, ['fieldId']);
  const parsed = parseOrFail(UpdateFieldInput, value);
  if (parsed.name === undefined && parsed.options === undefined && parsed.listIds === undefined) {
    throw new DomainFailure(validation([{ path: [], code: 'empty_changes' }]));
  }
  return {
    fieldId: id,
    name: parsed.name === undefined ? null : normalizeFieldName(parsed.name),
    options: parsed.options === undefined ? null : normalizeOptions(parsed.options, true),
    listIds: parsed.listIds === undefined ? null : uniqueListIds(parsed.listIds),
  };
}

export function normalizeDeleteFieldInput(fieldId: unknown): NormalizedDeleteField {
  return { fieldId: parseOrFail(FieldId, fieldId, ['fieldId']) };
}

export interface StoredFieldOption {
  readonly id: FieldOptionId;
  readonly position: string;
}

export interface FieldOptionsDiff<Option extends { readonly id: FieldOptionId | null }> {
  readonly kept: readonly FieldOptionId[];
  readonly added: readonly { readonly index: number; readonly option: Option }[];
  readonly removed: readonly FieldOptionId[];
  readonly reordered: readonly FieldOptionId[];
}

export function diffFieldOptions<Option extends { readonly id: FieldOptionId | null }>(
  current: readonly StoredFieldOption[],
  next: readonly Option[],
): FieldOptionsDiff<Option> {
  const stored = new Map(current.map((option) => [option.id, option.position]));
  const requested = new Set(next.flatMap((option) => (option.id === null ? [] : [option.id])));
  const kept: FieldOptionId[] = [];
  const added: { index: number; option: Option }[] = [];
  const reordered: FieldOptionId[] = [];
  next.forEach((option, index) => {
    if (option.id === null) {
      added.push({ index, option });
      return;
    }
    const position = stored.get(option.id);
    if (position === undefined) return;
    kept.push(option.id);
    if (position !== optionPosition(index)) reordered.push(option.id);
  });
  return { kept, added, removed: current.filter((option) => !requested.has(option.id)).map((option) => option.id), reordered };
}

export function unknownOptionIssues(current: readonly StoredFieldOption[], next: readonly { readonly id: FieldOptionId | null }[]): ValidationIssue[] {
  const known = new Set(current.map((option) => option.id));
  return next.flatMap((option, index): ValidationIssue[] =>
    option.id !== null && !known.has(option.id) ? [{ path: ['options', index, 'id'], code: 'unknown_option' }] : [],
  );
}
