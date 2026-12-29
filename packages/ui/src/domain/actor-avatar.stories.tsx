import { claudeCode, codex, you } from '#fixtures/tasks';

import type { Meta, StoryObj } from '../storybook/csf';
import { ActorAvatar } from './actor-avatar';

const meta = {
  title: 'Domain/ActorAvatar',
  component: ActorAvatar,
  args: { actor: you },
} satisfies Meta<typeof ActorAvatar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Human: Story = {};

export const Agent: Story = { args: { actor: claudeCode } };

export const WithName: Story = {
  name: 'With name',
  render: () => (
    <div className="flex flex-col gap-2">
      <ActorAvatar actor={you} showName />
      <ActorAvatar actor={claudeCode} showName />
      <ActorAvatar actor={codex} showName />
    </div>
  ),
};

export const Sizes: Story = {
  render: () => (
    <div className="flex items-end gap-3">
      {(['xs', 'sm', 'default', 'lg'] as const).map((size) => (
        <div key={size} className="flex items-end gap-1.5">
          <ActorAvatar actor={you} size={size} />
          <ActorAvatar actor={claudeCode} size={size} />
        </div>
      ))}
    </div>
  ),
};
