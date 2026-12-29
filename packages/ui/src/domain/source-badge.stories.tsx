import type { ItemSource } from '#lib/domain';

import type { Meta, StoryObj } from '../storybook/csf';
import { SourceBadge } from './source-badge';

const source: ItemSource = {
  system: 'obsidian',
  vault: 'Personal vault',
  path: 'Projects/Physalis/Architecture decisions.md',
  importedAt: '2026-10-26T21:14:00-03:00',
};

const meta = {
  title: 'Domain/SourceBadge',
  component: SourceBadge,
  args: { source },
} satisfies Meta<typeof SourceBadge>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Chip: Story = {};

export const Path: Story = { args: { variant: 'path' } };

export const Full: Story = { args: { variant: 'full' } };

export const LongPath: Story = {
  name: 'Long path',
  args: {
    variant: 'full',
    source: { ...source, path: 'Areas/Work/Clients/Acme/Follow-up meetings/2026/October/Quarter retrospective and next steps.md' },
  },
  decorators: [
    (Story) => (
      <div className="max-w-xs">
        <Story />
      </div>
    ),
  ],
};
