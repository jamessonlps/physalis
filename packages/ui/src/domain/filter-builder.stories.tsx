import { useState } from 'react';

import { TODAY, people, sampleFields, sampleTags, statuses } from '#fixtures/tasks';
import { sampleAdvancedFilter } from '#fixtures/workspace';
import { newCondition, newGroup } from '#lib/filter';

import { type Meta, type StoryObj } from '../storybook/csf';
import { FilterBuilder, type FilterBuilderProps } from './filter-builder';

function Interactive(props: FilterBuilderProps) {
  const [value, setValue] = useState(props.value);
  return <FilterBuilder {...props} value={value} onChange={setValue} />;
}

const meta = {
  title: 'Domain/FilterBuilder',
  component: FilterBuilder,
  args: {
    value: sampleAdvancedFilter,
    onChange: () => undefined,
    statuses,
    assignees: people,
    tags: sampleTags,
    fields: sampleFields,
    today: TODAY,
  },
  render: (args) => <Interactive {...args} />,
  decorators: [
    (Story) => (
      <div className="max-w-3xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof FilterBuilder>;

export default meta;
type Story = StoryObj<typeof meta>;

export const NestedGroups: Story = { name: 'Nested groups' };

export const OneCondition: Story = {
  name: 'One condition',
  args: { value: newGroup('and', [{ ...newCondition('priority', sampleFields), value: ['urgent'] }]) },
};

export const Empty: Story = { args: { value: newGroup('and', []) } };

export const IncompleteCondition: Story = {
  name: 'Incomplete condition',
  args: {
    value: newGroup('and', [
      { ...newCondition('type', sampleFields), value: ['bug'] },
      newCondition('tag', sampleFields),
    ]),
  },
};

export const DatesAndTexts: Story = {
  name: 'Dates, numbers and texts',
  args: {
    value: newGroup('or', [
      { ...newCondition('due', sampleFields), operator: 'before', value: '2026-11-05' },
      { ...newCondition('estimate', sampleFields), operator: 'gt', value: 120 },
      { ...newCondition('title', sampleFields), operator: 'contains', value: 'obsidian' },
      { ...newCondition('blocked', sampleFields), operator: 'yes', value: null },
    ]),
  },
};

export const NoSummary: Story = { name: 'Without summary', args: { summary: false } };
