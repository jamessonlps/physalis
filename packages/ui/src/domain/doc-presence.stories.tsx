import { claudeCode, codex, you } from '#fixtures/tasks';

import type { Meta, StoryObj } from '../storybook/csf';
import { AgentEditingNotice, DocPeers, DocPresence } from './doc-presence';

const since = '2026-10-27T14:27:00-03:00';

const meta = {
  title: 'Domain/DocPresence',
  component: DocPresence,
  args: { editors: [{ actor: you, since }] },
} satisfies Meta<typeof DocPresence>;

export default meta;
type Story = StoryObj<typeof meta>;

export const OnlyYou: Story = { name: 'Only you' };

export const YouAndAgent: Story = {
  name: 'You and an agent',
  args: { editors: [{ actor: you, since }, { actor: claudeCode, since }] },
};

export const TwoAgents: Story = {
  name: 'Two agents',
  args: { editors: [{ actor: claudeCode, since }, { actor: codex, since }] },
};

export const Nobody: Story = { name: "No one (doesn't show)", args: { editors: [] } };

export const AgentWarning: Story = {
  name: 'Notice of agent editing',
  render: () => (
    <div className="max-w-xl">
      <AgentEditingNotice editors={[{ actor: you, since }, { actor: claudeCode, since }]} />
    </div>
  ),
};

export const TwoAgentsWarning: Story = {
  name: 'Notice with two agents',
  render: () => (
    <div className="max-w-xl">
      <AgentEditingNotice editors={[{ actor: claudeCode, since }, { actor: codex, since }]} />
    </div>
  ),
};

export const OtherTabs: Story = {
  name: 'Other tabs',
  render: () => (
    <div className="flex flex-col gap-3">
      <DocPeers
        peers={[
          { id: 'peer-bruno', name: 'Bruno Lima', self: false },
          { id: 'peer-ana', name: 'Ana Souza', self: false },
          { id: 'peer-you', name: 'John', self: true },
        ]}
      />
      <DocPeers peers={[{ id: 'peer-you', name: 'John', self: true }]} />
    </div>
  ),
};
