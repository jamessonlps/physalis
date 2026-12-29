import { describe, expect, it } from 'vitest';
import {
  CreateFieldInput,
  DeleteFieldResponse,
  DOMAIN_RESOURCES,
  FIELD_LISTS_MAX,
  FIELD_NAME_MAX,
  FIELD_OPTION_LABEL_MAX,
  FIELD_OPTIONS_MAX,
  FIELD_TYPES,
  FieldDef,
  FieldName,
  FieldOptionInput,
  FieldUsage,
  ListFieldsOutput,
  NATIVE_FIELD_NAMES,
  nativeFieldNameOf,
  UpdateFieldInput,
} from './index.ts';

const FIELD = '019a0000-0000-7000-8000-000000006001';
const OPTION_A = '019a0000-0000-7000-8000-000000006101';
const OPTION_B = '019a0000-0000-7000-8000-000000006102';
const LIST = '019a0000-0000-7000-8000-000000001100';

const ids = (count: number) => Array.from({ length: count }, (_, index) => `019a0000-0000-7000-8000-${String(index).padStart(12, '0')}`);

describe('custom field contracts', () => {
  it('[contracts:field-definitions] the types, the limits and the field not_found resource', () => {
    expect(FIELD_TYPES).toEqual(['text', 'number', 'date', 'dropdown']);
    expect([FIELD_NAME_MAX, FIELD_OPTION_LABEL_MAX, FIELD_OPTIONS_MAX, FIELD_LISTS_MAX]).toEqual([60, 40, 50, 200]);
    expect(DOMAIN_RESOURCES).toContain('field');
    expect(FieldName.parse('  Client \n')).toBe('Client');
    expect(FieldName.safeParse('   ').success).toBe(false);
    expect(FieldName.safeParse('a'.repeat(FIELD_NAME_MAX)).success).toBe(true);
    expect(FieldName.safeParse('a'.repeat(FIELD_NAME_MAX + 1)).success).toBe(false);
  });

  it('[contracts:field-definitions] the option carries a 1 to 40 label and a palette color, with an id (an option that already exists) or without an id (new)', () => {
    expect(FieldOptionInput.parse({ label: ' High ', color: 'red' })).toEqual({ label: 'High', color: 'red' });
    expect(FieldOptionInput.parse({ id: OPTION_A, label: 'High', color: 'red' })).toEqual({ id: OPTION_A, label: 'High', color: 'red' });
    expect(FieldOptionInput.safeParse({ id: 'x', label: 'High', color: 'red' }).success).toBe(false);
    expect(FieldOptionInput.safeParse({ label: '', color: 'red' }).success).toBe(false);
    expect(FieldOptionInput.safeParse({ label: 'a'.repeat(FIELD_OPTION_LABEL_MAX + 1), color: 'red' }).success).toBe(false);
    expect(FieldOptionInput.safeParse({ label: 'High', color: '#f00' }).success).toBe(false);
  });

  it('[contracts:field-definitions] create requires name, type, options and lists, with up to 50 options and 200 lists', () => {
    const base = { name: 'Client', type: 'text', options: [], listIds: [LIST] };
    expect(CreateFieldInput.parse(base)).toEqual(base);
    expect(CreateFieldInput.safeParse({ ...base, type: 'boolean' }).success).toBe(false);
    expect(CreateFieldInput.safeParse({ name: 'Client', type: 'text', listIds: [] }).success).toBe(false);
    const option = { label: 'High', color: 'red' };
    expect(CreateFieldInput.safeParse({ ...base, type: 'dropdown', options: Array.from({ length: FIELD_OPTIONS_MAX }, () => option) }).success).toBe(true);
    expect(CreateFieldInput.safeParse({ ...base, type: 'dropdown', options: Array.from({ length: FIELD_OPTIONS_MAX + 1 }, () => option) }).success).toBe(false);
    expect(CreateFieldInput.safeParse({ ...base, listIds: ids(FIELD_LISTS_MAX) }).success).toBe(true);
    expect(CreateFieldInput.safeParse({ ...base, listIds: ids(FIELD_LISTS_MAX + 1) }).success).toBe(false);
    expect(CreateFieldInput.safeParse({ ...base, listIds: ['x'] }).success).toBe(false);
  });

  it('[contracts:field-definitions] the patch is strict: a type in the body is refused, and the empty patch passes the contract (the core refuses it with empty_changes)', () => {
    expect(UpdateFieldInput.parse({ name: ' New ' })).toEqual({ name: 'New' });
    expect(UpdateFieldInput.parse({ options: [{ id: OPTION_A, label: 'High', color: 'red' }], listIds: [LIST] }).listIds).toEqual([LIST]);
    expect(UpdateFieldInput.safeParse({ name: 'New', type: 'number' }).success).toBe(false);
    expect(UpdateFieldInput.safeParse({ extra: 1 }).success).toBe(false);
    expect(UpdateFieldInput.safeParse({ options: Array.from({ length: FIELD_OPTIONS_MAX + 1 }, () => ({ label: 'a', color: 'red' })) }).success).toBe(false);
    expect(UpdateFieldInput.safeParse({}).success).toBe(true);
  });

  it('[contracts:field-definitions] the read carries the options in order, the lists and, in the usage, how many tasks have a value', () => {
    const field = {
      id: FIELD,
      name: 'Priority',
      type: 'dropdown',
      options: [
        { id: OPTION_B, label: 'Low', color: 'gray' },
        { id: OPTION_A, label: 'High', color: 'red' },
      ],
      listIds: [LIST],
    };
    expect(FieldDef.parse(field).options.map((option) => option.id)).toEqual([OPTION_B, OPTION_A]);
    expect(FieldUsage.safeParse({ ...field, taskCount: -1 }).success).toBe(false);
    expect(ListFieldsOutput.parse({ items: [{ ...field, taskCount: 2 }] }).items[0]?.taskCount).toBe(2);
    expect(DeleteFieldResponse.parse({ id: FIELD })).toEqual({ id: FIELD });
    expect(DeleteFieldResponse.safeParse({ id: 'x' }).success).toBe(false);
  });

  it('[contracts:field-definitions] nativeFieldNameOf ignores accents, case and leading or trailing spaces and returns the native name', () => {
    expect(nativeFieldNameOf('Descricao')).toBe('descrição');
    expect(nativeFieldNameOf('  ESTIMATIVA ')).toBe('estimativa');
    expect(nativeFieldNameOf('Início')).toBe('início');
    expect(nativeFieldNameOf('INICIO')).toBe('início');
    expect(nativeFieldNameOf('Estimativa de esforço')).toBeNull();
    expect(nativeFieldNameOf('Cliente')).toBeNull();
    for (const name of NATIVE_FIELD_NAMES) expect(nativeFieldNameOf(name), name).toBe(name);
  });
});
