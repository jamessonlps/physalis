import { organizeFields, columnsWithFields } from '#fixtures/organize';
import { DEFAULT_COLUMNS } from '#lib/domain';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ColumnSettings } from './column-settings';

const meta = {
  title: 'Domain/ColumnSettings',
  component: ColumnSettings,
  args: {
    columns: [...DEFAULT_COLUMNS],
    fields: organizeFields,
    onChange: logAction('onChange'),
  },
  decorators: [
    (Story) => (
      <div className="min-h-96">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ColumnSettings>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};

export const Open: Story = { args: { defaultOpen: true } };

export const WithFields: Story = { name: 'With custom fields', args: { defaultOpen: true, columns: columnsWithFields } };

export const Reordered: Story = {
  name: 'Reordered and hidden',
  args: { defaultOpen: true, columns: ['field:field-area', 'priority', 'assignee', 'due'] },
};

export const TitleOnly: Story = { name: 'Title only', args: { defaultOpen: true, columns: [] } };
