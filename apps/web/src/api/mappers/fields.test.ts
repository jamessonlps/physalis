import { it, expect, describe } from 'vitest';
import { FieldDef, FieldUsage } from '@physalis/contracts';

import { toCustomFieldDef, toCustomFieldUsage } from './fields';

const FIELD = '00000000-0000-4000-8000-000000000b01';
const OPTION_A = '00000000-0000-4000-8000-000000000c01';
const OPTION_B = '00000000-0000-4000-8000-000000000c02';
const LIST_A = '00000000-0000-4000-8000-000000000d01';

const DROPDOWN = {
  id: FIELD,
  name: 'Urgency',
  type: 'dropdown',
  options: [
    { id: OPTION_A, label: 'High', color: 'red' },
    { id: OPTION_B, label: 'Low', color: 'green' },
  ],
  listIds: [LIST_A],
};

describe('[web-api:fields] custom field definitions client', () => {

  it('[web-api:fields] the adapters copy only what the screen uses and do not share the response arrays', () => {
    const field = FieldDef.parse(DROPDOWN);
    const converted = toCustomFieldDef({ ...field, ...{ extra: 1 } });
    const usage = toCustomFieldUsage(FieldUsage.parse({ ...DROPDOWN, taskCount: 2 }));

    expect(converted).toEqual({ id: FIELD, name: 'Urgency', type: 'dropdown', options: DROPDOWN.options, listIds: [LIST_A] });
    expect(converted.listIds).not.toBe(field.listIds);
    expect(converted.options[0]).not.toBe(field.options[0]);
    expect(usage).toEqual({ field: converted, taskCount: 2 });
  });
});

describe('[web-api:fields-draft] the screen draft as an API request', () => {

  it('[web-api:fields-draft] the read becomes CustomFieldUsage with the field, the options and the number of tasks', () => {
    expect(toCustomFieldUsage(FieldUsage.parse({ ...DROPDOWN, taskCount: 5, options: [], listIds: [] }))).toEqual({
      field: { id: FIELD, name: 'Urgency', type: 'dropdown', options: [], listIds: [] },
      taskCount: 5,
    });
  });
});
