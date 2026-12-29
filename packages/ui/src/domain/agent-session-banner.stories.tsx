import { endedSession, NOW, sampleSession } from '#fixtures/tasks';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { AgentSessionBanner } from './agent-session-banner';

const meta = {
  title: 'Domain/AgentSessionBanner',
  component: AgentSessionBanner,
  parameters: { layout: 'fullscreen' },
  args: {
    session: sampleSession,
    now: NOW,
    connectionId: 'tok-1',
    onUndoImport: logAction('onUndoImport'),
    onDismiss: logAction('onDismiss'),
  },
} satisfies Meta<typeof AgentSessionBanner>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Active: Story = {};

export const Ended: Story = { args: { session: endedSession } };

export const SameName: Story = {
  name: 'Agent with the connection name',
  args: { session: { ...sampleSession, agent: { ...sampleSession.agent, name: sampleSession.name } } },
};
