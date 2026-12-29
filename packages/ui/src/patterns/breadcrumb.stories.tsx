import type { Meta, StoryObj } from '../storybook/csf';
import { Breadcrumb } from './breadcrumb';

const meta = {
  title: 'Patterns/Breadcrumb',
  component: Breadcrumb,
  args: { items: [{ label: 'Physalis' }, { label: 'v0.0' }, { label: 'Backend' }] },
} satisfies Meta<typeof Breadcrumb>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const ComLink: Story = {
  name: 'With a link to the list',
  args: {
    items: [{ label: 'Physalis' }, { label: 'v0.0' }, { label: 'Backend', to: { kind: 'list', listId: 'l-backend' } }],
  },
};

export const LongNames: Story = {
  name: 'Long names in little space',
  args: {
    items: [{ label: 'Personal' }, { label: 'Home and the 2026 moves' }, { label: 'Office renovation and library' }],
  },
  decorators: [
    (Story) => (
      <div className="w-64 border border-dashed border-input p-2">
        <Story />
      </div>
    ),
  ],
};
