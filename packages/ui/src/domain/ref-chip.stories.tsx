import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { RefChip } from './ref-chip';

const meta = {
  title: 'Domain/RefChip',
  component: RefChip,
  args: { code: 'TASK-118' },
} satisfies Meta<typeof RefChip>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Medium: Story = { name: 'Medium', args: { size: 'md' } };

export const Copiavel: Story = {
  name: 'Copyable',
  args: { size: 'md', onCopy: logAction('onCopy') },
};

export const WithTitle: Story = { name: 'With title', args: { code: 'DOC-12', title: 'Hybrid search: decisions' } };

export const InText: Story = {
  name: 'In running text',
  render: (args) => (
    <p className="max-w-md text-base">
      The agent cited <RefChip {...args} /> and <RefChip {...args} code="TASK-104" /> in the answer, with the revision of each
      one.
    </p>
  ),
};
