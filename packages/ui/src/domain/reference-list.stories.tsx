import { referenceRowsAllOrigins, referenceRowsMentionsOnly, referenceRowsOfDoc } from '#fixtures/references';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ReferenceList } from './reference-list';

const meta = {
  title: 'Domain/ReferenceList',
  component: ReferenceList,
  parameters: { layout: 'padded' },
  args: {
    items: referenceRowsAllOrigins,
    onOpen: logAction('onOpen'),
    onUnlink: logAction('onUnlink'),
    note: true,
  },
  decorators: [
    (Story) => (
      <div className="max-w-xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ReferenceList>;

export default meta;
type Story = StoryObj<typeof meta>;

export const WithAllThreeOrigins: Story = { name: 'With the three sources' };

export const MentionOnly: Story = { name: 'Mention only', args: { items: referenceRowsMentionsOnly } };

export const Empty: Story = { args: { items: [], empty: 'No linked or mentioned docs.' } };

export const ReadOnly: Story = { name: 'Read-only', args: { onUnlink: undefined, onOpen: undefined } };

export const NoMarks: Story = { name: 'No marks', args: { items: referenceRowsOfDoc, marks: false, note: false } };
