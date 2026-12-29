import { FIELD_NAME_MAX, FIELD_OPTION_LABEL_MAX, FieldId, FieldOptionId, ListId } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  assertOptionsForType,
  diffFieldOptions,
  normalizeCreateFieldInput,
  normalizeDeleteFieldInput,
  normalizeFieldName,
  normalizeUpdateFieldInput,
  optionPosition,
  unknownOptionIssues,
} from './fields.ts';

const FIELD = FieldId.parse('019a0000-0000-7000-8000-000000006001');
const A = FieldOptionId.parse('019a0000-0000-7000-8000-000000006101');
const B = FieldOptionId.parse('019a0000-0000-7000-8000-000000006102');
const C = FieldOptionId.parse('019a0000-0000-7000-8000-000000006103');
const D = FieldOptionId.parse('019a0000-0000-7000-8000-000000006104');
const L1 = ListId.parse('019a0000-0000-7000-8000-000000001101');
const L2 = ListId.parse('019a0000-0000-7000-8000-000000001102');

function failureOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse the request');
}

const validation = (...issues: { path: (string | number)[]; code: string }[]) => ({ kind: 'validation', issues });
const issue = (path: (string | number)[], code: string) => ({ path, code });

describe('[core:field-normalization] normalized field requests', () => {
  it('[core:field-normalization] the name goes to NFC and loses the spaces at the ends; NUL and anything over 60 after NFC are refused on name', () => {
    expect(normalizeFieldName('Café')).toBe('Café');
    expect(normalizeCreateFieldInput({ name: '  Client \n', type: 'text', options: [], listIds: [] }).name).toBe('Client');
    expect(failureOf(() => normalizeFieldName('a\u0000b'))).toEqual(validation(issue(['name'], 'invalid_character')));
    expect(failureOf(() => normalizeFieldName('a'.repeat(FIELD_NAME_MAX + 1)))).toEqual(validation(issue(['name'], 'too_big')));
    expect(normalizeFieldName('a'.repeat(FIELD_NAME_MAX))).toHaveLength(FIELD_NAME_MAX);
  });

  it('[core:field-normalization] a native field name is native_field_name, in another case, without accents or with a space; a similar name that is not native is accepted', () => {
    for (const name of ['Descrição', 'descricao', ' ESTIMATIVA ', 'Inicio', 'Tipo de tarefa']) {
      expect(failureOf(() => normalizeFieldName(name)), name).toEqual(validation(issue(['name'], 'native_field_name')));
    }
    expect(failureOf(() => normalizeCreateFieldInput({ name: 'estimativa', type: 'number', options: [], listIds: [] }))).toEqual(
      validation(issue(['name'], 'native_field_name')),
    );
    expect(failureOf(() => normalizeUpdateFieldInput(FIELD, { name: 'Responsável' }))).toEqual(validation(issue(['name'], 'native_field_name')));
    expect(normalizeFieldName('Estimativa de esforço')).toBe('Estimativa de esforço');
  });

  it('[core:field-normalization] a request outside the contract is validation on the field\'s path', () => {
    expect(failureOf(() => normalizeCreateFieldInput({ name: '', type: 'text', options: [], listIds: [] }))).toEqual(validation(issue(['name'], 'too_small')));
    expect(failureOf(() => normalizeCreateFieldInput({ name: 'a', type: 'boolean', options: [], listIds: [] }))).toEqual(validation(issue(['type'], 'invalid_value')));
    expect(failureOf(() => normalizeUpdateFieldInput(FIELD, { type: 'number' }))).toEqual(validation(issue([], 'unrecognized_keys')));
  });

  it('[core:field-normalization] the dropdown requires an option (options_required) and the other types do not accept any (options_not_allowed), both on options', () => {
    const option = { label: 'High', color: 'red' };
    expect(failureOf(() => normalizeCreateFieldInput({ name: 'Urgency', type: 'dropdown', options: [], listIds: [] }))).toEqual(
      validation(issue(['options'], 'options_required')),
    );
    for (const type of ['text', 'number', 'date'] as const) {
      expect(failureOf(() => normalizeCreateFieldInput({ name: 'Field', type, options: [option], listIds: [] })), type).toEqual(
        validation(issue(['options'], 'options_not_allowed')),
      );
      expect(() => {
        assertOptionsForType(type, []);
      }).not.toThrow();
    }
    expect(() => {
      assertOptionsForType('dropdown', [option]);
    }).not.toThrow();
    expect(failureOf(() => {
        assertOptionsForType('dropdown', []);
      })).toEqual(validation(issue(['options'], 'options_required')));
    expect(failureOf(() => {
        assertOptionsForType('text', [option]);
      })).toEqual(validation(issue(['options'], 'options_not_allowed')));
  });

  it('[core:field-normalization] the option\'s label goes to NFC; NUL and anything over 40 are refused on options[i].label; a repeated label is accepted', () => {
    const created = normalizeCreateFieldInput({
      name: 'Urgency',
      type: 'dropdown',
      options: [
        { label: ' High ', color: 'red' },
        { label: 'High', color: 'blue' },
      ],
      listIds: [],
    });
    expect(created.options).toEqual([
      { id: null, label: 'High', color: 'red' },
      { id: null, label: 'High', color: 'blue' },
    ]);
    expect(
      failureOf(() =>
        normalizeCreateFieldInput({
          name: 'P',
          type: 'dropdown',
          options: [{ label: 'a\u0000b', color: 'red' }, { label: 'ok', color: 'red' }, { label: 'a'.repeat(FIELD_OPTION_LABEL_MAX), color: 'red' }],
          listIds: [],
        }),
      ),
    ).toEqual(validation(issue(['options', 0, 'label'], 'invalid_character')));
    expect(normalizeCreateFieldInput({ name: 'P', type: 'dropdown', options: [{ label: 'a'.repeat(FIELD_OPTION_LABEL_MAX), color: 'red' }], listIds: [] }).options).toHaveLength(1);
  });

  it('[core:field-normalization] on create, any option id is unknown_option on options[i].id', () => {
    expect(
      failureOf(() =>
        normalizeCreateFieldInput({
          name: 'P',
          type: 'dropdown',
          options: [{ label: 'a', color: 'red' }, { id: A, label: 'b', color: 'red' }],
          listIds: [],
        }),
      ),
    ).toEqual(validation(issue(['options', 1, 'id'], 'unknown_option')));
  });

  it('[core:field-normalization] editing validates the id on fieldId, requires a name, options or lists (empty_changes), and sets null on what did not come', () => {
    expect(failureOf(() => normalizeUpdateFieldInput('x', { name: 'a' }))).toEqual(validation(issue(['fieldId'], 'invalid_format')));
    expect(failureOf(() => normalizeUpdateFieldInput(FIELD, {}))).toEqual(validation(issue([], 'empty_changes')));
    expect(normalizeUpdateFieldInput(FIELD, { name: ' Client ' })).toEqual({ fieldId: FIELD, name: 'Client', options: null, listIds: null });
    expect(normalizeUpdateFieldInput(FIELD, { listIds: [] })).toEqual({ fieldId: FIELD, name: null, options: null, listIds: [] });
    expect(normalizeUpdateFieldInput(FIELD, { options: [{ id: A, label: 'High', color: 'red' }, { label: 'New', color: 'blue' }] })).toEqual({
      fieldId: FIELD,
      name: null,
      options: [
        { id: A, label: 'High', color: 'red' },
        { id: null, label: 'New', color: 'blue' },
      ],
      listIds: null,
    });
  });

  it('[core:field-normalization] the same option id twice is duplicate_option on the second use', () => {
    expect(
      failureOf(() =>
        normalizeUpdateFieldInput(FIELD, {
          options: [{ id: A, label: 'a', color: 'red' }, { id: B, label: 'b', color: 'red' }, { id: A, label: 'c', color: 'red' }],
        }),
      ),
    ).toEqual(validation(issue(['options', 2, 'id'], 'duplicate_option')));
  });

  it('[core:field-normalization] listIds has no repeats, in the received order (the first occurrence counts)', () => {
    expect(normalizeCreateFieldInput({ name: 'Client', type: 'text', options: [], listIds: [L2, L1, L2, L1] }).listIds).toEqual([L2, L1]);
    expect(normalizeUpdateFieldInput(FIELD, { listIds: [L1, L1, L2] }).listIds).toEqual([L1, L2]);
  });

  it('[core:field-normalization] deleting validates the id on fieldId', () => {
    expect(failureOf(() => normalizeDeleteFieldInput('x'))).toEqual(validation(issue(['fieldId'], 'invalid_format')));
    expect(normalizeDeleteFieldInput(FIELD)).toEqual({ fieldId: FIELD });
  });

  it('[core:field-normalization] an option\'s position is the four-digit index', () => {
    expect([0, 1, 12, 49].map(optionPosition)).toEqual(['0000', '0001', '0012', '0049']);
  });
});

describe('[core:field-options-diff] kept, new, removed and reordered', () => {
  const stored = [
    { id: A, position: '0000' },
    { id: B, position: '0001' },
    { id: C, position: '0002' },
  ];

  it('[core:field-options-diff] the same set in the same order changes nothing', () => {
    expect(diffFieldOptions(stored, [{ id: A }, { id: B }, { id: C }])).toEqual({ kept: [A, B, C], added: [], removed: [], reordered: [] });
  });

  it('[core:field-options-diff] an option with no id is new, with its index, and the one that did not come is removed', () => {
    const next = [{ id: A, label: 'a' }, { id: null, label: 'new' }, { id: C, label: 'c' }];

    const diff = diffFieldOptions(stored, next);

    expect(diff.kept).toEqual([A, C]);
    expect(diff.added).toEqual([{ index: 1, option: { id: null, label: 'new' } }]);
    expect(diff.removed).toEqual([B]);
    expect(diff.reordered).toEqual([]);
  });

  it('[core:field-options-diff] only reordering keeps them all and lists the ones that changed position', () => {
    const diff = diffFieldOptions(stored, [{ id: C }, { id: B }, { id: A }]);

    expect(diff).toEqual({ kept: [C, B, A], added: [], removed: [], reordered: [C, A] });
  });

  it('[core:field-options-diff] removing the first one shifts the others, which get another position', () => {
    expect(diffFieldOptions(stored, [{ id: B }, { id: C }])).toEqual({ kept: [B, C], added: [], removed: [A], reordered: [B, C] });
  });

  it('[core:field-options-diff] the stored position (and not the reading order) decides which one was reordered', () => {
    const odd = [{ id: A, position: 'a0' }, { id: B, position: '0001' }];

    expect(diffFieldOptions(odd, [{ id: A }, { id: B }]).reordered).toEqual([A]);
  });

  it('[core:field-options-diff] an id the field does not have belongs to no group, and unknownOptionIssues points to it on options[i].id', () => {
    const next = [{ id: A }, { id: D }, { id: null }];

    expect(diffFieldOptions(stored, next)).toEqual({ kept: [A], added: [{ index: 2, option: { id: null } }], removed: [B, C], reordered: [] });
    expect(unknownOptionIssues(stored, next)).toEqual([issue(['options', 1, 'id'], 'unknown_option')]);
    expect(unknownOptionIssues(stored, [{ id: A }, { id: null }])).toEqual([]);
  });
});
