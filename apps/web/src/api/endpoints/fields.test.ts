import { it, expect, describe } from 'vitest';
import type { CustomFieldDraft } from '@physalis/ui';

import { toFieldInput } from './fields';

const OPTION_A = '00000000-0000-4000-8000-000000000c01';
const OPTION_B = '00000000-0000-4000-8000-000000000c02';
const LIST_A = '00000000-0000-4000-8000-000000000d01';
const LIST_B = '00000000-0000-4000-8000-000000000d02';

const DRAFT: CustomFieldDraft = {
  name: 'Urgency',
  type: 'dropdown',
  options: [
    { id: OPTION_A, label: 'High', color: 'red' },
    { id: 'new-option-1', label: 'Medium', color: 'orange' },
  ],
  listIds: [LIST_A, LIST_B],
};

describe('[web-api:fields-draft] the screen draft as an API request', () => {
  it('[web-api:fields-draft] the option with an id the field already has carries the id; the new from the screen (new-option-N) goes without an id', () => {
    const input = toFieldInput(DRAFT, [OPTION_A, OPTION_B]);

    expect(input.options).toEqual([{ id: OPTION_A, label: 'High', color: 'red' }, { label: 'Medium', color: 'orange' }]);
    expect(input).toMatchObject({ name: 'Urgency', type: 'dropdown', listIds: [LIST_A, LIST_B] });
  });

  it('[web-api:fields-draft] on create, no option carries an id, even if the draft brings ids', () => {
    expect(toFieldInput(DRAFT, []).options).toEqual([{ label: 'High', color: 'red' }, { label: 'Medium', color: 'orange' }]);
  });

  it('[web-api:fields-draft] only the dropdown carries options: text, number and date go with an empty list', () => {
    for (const type of ['text', 'number', 'date'] as const) {
      expect(toFieldInput({ ...DRAFT, type }, [OPTION_A]).options, type).toEqual([]);
    }
  });
});
