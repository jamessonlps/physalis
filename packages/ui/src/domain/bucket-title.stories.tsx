import { people, sampleTags } from '#fixtures/tasks';
import { BUCKET_MARKS } from '#fixtures/organize';

import type { Meta, StoryObj } from '../storybook/csf';
import { BucketTitle } from './bucket-title';

const meta = {
  title: 'Domain/BucketTitle',
  component: BucketTitle,
  args: { label: 'Backend', mark: { kind: 'category', color: 'red' } },
} satisfies Meta<typeof BucketTitle>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const AllMarks: Story = {
  name: 'All marks',
  render: () => (
    <ul className="flex flex-col gap-2 text-lg font-bold">
      {BUCKET_MARKS.map((item) => (
        <li key={item.label}>
          <BucketTitle label={item.label} mark={item.mark} />
        </li>
      ))}
      {sampleTags.slice(0, 2).map((tag) => (
        <li key={tag.id}>
          <BucketTitle label={tag.name} mark={{ kind: 'category', color: tag.color }} />
        </li>
      ))}
      <li>
        <BucketTitle label="You" mark={{ kind: 'actor', actor: people[0] ?? null }} />
      </li>
    </ul>
  ),
};
