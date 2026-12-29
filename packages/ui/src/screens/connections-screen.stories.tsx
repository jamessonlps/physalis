import { NOW, claudeConnection, createdTokenSecret, sampleConnections, sampleConnectionsWithApp, sampleSpaces } from '#fixtures/tasks';
import { WIDE_STORY } from '#fixtures/viewports';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ConnectionsScreen } from './connections-screen';
import type { CreatedConnection } from '#lib/domain';

const meta = {
  title: 'Screens/Settings/Connections',
  component: ConnectionsScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    state: 'ready',
    connections: sampleConnections,
    spaces: sampleSpaces,
    now: NOW,
    serverUrl: 'http://127.0.0.1:8787/mcp',
    onCreate: logAction('onCreate'),
    onCloseCreate: logAction('onCloseCreate'),
    onCopy: logAction('onCopy'),
    onRetry: logAction('onRetry'),
    onHelpOpenChange: logAction('onHelpOpenChange'),
  },
  decorators: [
    (Story) => (
      <AppFrame section="settings">
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof ConnectionsScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const WithAuthorizedApp: Story = { name: 'With authorized app', args: { connections: sampleConnectionsWithApp } };

export const Empty: Story = { args: { connections: [] } };

export const CreateConnection: Story = { name: 'Create connection', args: { defaultCreateOpen: true } };

const created: CreatedConnection = {
  connection: { ...claudeConnection, id: 'tok-9', name: 'Claude Code on the new laptop', lastUsedAt: null, openPeriod: null, createdAt: NOW },
  secret: createdTokenSecret,
};

export const ConnectionCreated: Story = { name: 'Connection created', args: { createdConnection: created } };

export const ConnectionCreatedReadOnly: Story = {
  name: 'Connection created read-only',
  args: { createdConnection: { ...created, connection: { ...created.connection, name: 'Gemini just to look things up', scopes: [] } } },
};

export const ConnectionCreatedForOpenBot: Story = {
  name: 'Connection created to use OpenBot',
  args: { createdConnection: { ...created, connection: { ...created.connection, agent: { ...created.connection.agent, name: 'OpenBot in the living room' }, name: 'OpenBot in the living room' } } },
};

export const ConnectionCreatedOnMobile: Story = { name: 'Connection created on mobile', globals: MOBILE_GLOBALS, tags: ['mobile'], args: { createdConnection: created } };

export const Loading: Story = { args: { state: 'loading', connections: [] } };

export const Invalid: Story = { args: { state: 'error', connections: [] } };

export const WithHelpOpen: Story = { name: 'With help open', args: { helpOpen: true } };

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };

export const EmptyOnWide: Story = { name: 'Empty on a wide screen', ...WIDE_STORY, args: { connections: [] } };
