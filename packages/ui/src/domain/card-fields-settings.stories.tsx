import { organizeFields } from '#fixtures/organize';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { CardFieldsSettings } from './card-fields-settings';

const meta = {
  title: 'Domain/CardFieldsSettings',
  component: CardFieldsSettings,
  args: {
    value: ['field-area'],
    fields: organizeFields,
    onChange: logAction('onChange'),
  },
  decorators: [
    (Story) => (
      <div className="min-h-80">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof CardFieldsSettings>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};

export const Open: Story = { args: { defaultOpen: true } };

export const AllOnTheCard: Story = { name: 'All on the card', args: { defaultOpen: true, value: ['field-effort', 'field-area', 'field-client'] } };

export const NoFields: Story = { name: 'List without fields', args: { defaultOpen: true, value: [], fields: [] } };
