import { sampleTags } from '#fixtures/tasks';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { TagChip, TagChips } from './tag-chip';

const [backend] = sampleTags;

const meta = {
  title: 'Domain/TagChip',
  component: TagChip,
  args: { tag: backend ?? { id: 'tag-backend', name: 'backend', color: 'blue' } },
} satisfies Meta<typeof TagChip>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const WithRemove: Story = { name: 'With remove', args: { onRemove: logAction('onRemove') } };

export const LongName: Story = {
  name: 'Long name',
  args: { tag: { id: 'tag-long', name: 'external dependency blocking the delivery', color: 'orange' } },
  decorators: [
    (Story) => (
      <div className="w-40">
        <Story />
      </div>
    ),
  ],
};

export const AllColors: Story = {
  name: 'All colors',
  render: () => (
    <div className="flex flex-wrap gap-2">
      {sampleTags.map((tag) => (
        <TagChip key={tag.id} tag={tag} />
      ))}
    </div>
  ),
};

export const Queued: Story = {
  name: 'In a queue, with +N',
  render: () => (
    <div className="flex flex-col gap-3">
      <TagChips tags={sampleTags.slice(0, 1)} />
      <TagChips tags={sampleTags.slice(0, 2)} />
      <TagChips tags={sampleTags.slice(0, 5)} />
    </div>
  ),
};
