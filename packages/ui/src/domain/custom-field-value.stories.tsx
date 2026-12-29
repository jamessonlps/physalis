import { useState } from 'react';

import type { CustomFieldData as FieldValue } from '#lib/domain';
import { TODAY, sampleFields } from '#fixtures/tasks';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { CustomFieldValue, type CustomFieldValueProps } from './custom-field-value';

const [area, client, effort, delivery] = sampleFields;

function Live(props: CustomFieldValueProps) {
  const [value, setValue] = useState<FieldValue>(props.value);
  const { onChange, ...rest } = props;
  return (
    <div className="flex h-72 w-72 items-start">
      <CustomFieldValue
        {...rest}
        value={value}
        {...(onChange
          ? {
              onChange: (next: FieldValue) => {
                setValue(next);
                onChange(next);
              },
            }
          : {})}
      />
    </div>
  );
}

const meta = {
  title: 'Domain/CustomFieldValue',
  component: CustomFieldValue,
  args: {
    field: area ?? { id: 'f', name: 'Area', type: 'dropdown', options: [], listIds: [] },
    value: 'area-backend',
    today: TODAY,
    onChange: logAction('onChange'),
  },
  render: (args) => <Live {...args} />,
} satisfies Meta<typeof CustomFieldValue>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Dropdown: Story = {};

export const DropdownOpen: Story = { name: 'Dropdown open', args: { defaultOpen: true } };

export const PlainText: Story = { args: { field: client ?? sampleFields[0] ?? meta.args.field, value: 'Globex SA' } };

export const PlainTextOpen: Story = {
  name: 'Text open',
  args: { field: client ?? meta.args.field, value: 'Globex SA', defaultOpen: true },
};

export const NumberValue: Story = { name: 'Number', args: { field: effort ?? meta.args.field, value: 8.5 } };

export const Data: Story = { args: { field: delivery ?? meta.args.field, value: '2026-11-05' } };

export const Empty: Story = { args: { value: null } };

export const Cell: Story = { name: 'List cell', args: { variant: 'cell' } };

export const ReadOnly: Story = {
  name: 'Read-only',
  render: (args) => <CustomFieldValue field={args.field} value={args.value} today={args.today} variant="card" />,
};
