import { NOW, authorizedAppConnection, claudeConnection, codexConnection, expiredConnection, geminiConnection, manySessions, revokedConnection, sampleSessions, sampleSpaces } from '#fixtures/tasks';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ConnectionScreen } from './connection-screen';

const meta = {
  title: 'Screens/Settings/Connection',
  component: ConnectionScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    state: 'ready',
    connection: codexConnection,
    periods: sampleSessions.slice(1),
    spaces: sampleSpaces,
    now: NOW,
    onUpdate: (...args) => {
      logAction('onUpdate')(...args);
      return Promise.resolve(null);
    },
    onRevoke: logAction('onRevoke'),
    onRetry: logAction('onRetry'),
    onLoadMorePeriods: logAction('onLoadMorePeriods'),
  },
  decorators: [
    (Story) => (
      <AppFrame section="settings">
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof ConnectionScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const ManyWorkPeriods: Story = { name: 'Many periods', args: { connection: claudeConnection, periods: manySessions, hasMorePeriods: true } };

export const LoadingMorePeriods: Story = { name: 'Loading more periods', args: { connection: claudeConnection, periods: manySessions, hasMorePeriods: true, loadingMorePeriods: true } };

export const MorePeriodsWithError: Story = { name: 'More periods with error', args: { connection: claudeConnection, periods: manySessions, hasMorePeriods: true, loadMorePeriodsError: true } };

export const ReadOnly: Story = { name: 'Read-only', args: { connection: geminiConnection, periods: [] } };

export const PeriodInProgress: Story = { name: 'Period in progress', args: { connection: claudeConnection, periods: sampleSessions } };

export const AuthorizedApp: Story = { name: 'App authorized', args: { connection: authorizedAppConnection, periods: [] } };

export const Revoked: Story = { args: { connection: revokedConnection, periods: sampleSessions.slice(1) } };

export const Expired: Story = { args: { connection: expiredConnection, periods: [] } };

export const Editing: Story = { args: { defaultEditOpen: true } };

export const NoActivity: Story = { name: 'No activity', args: { periods: [] } };

export const ActivityLoading: Story = { name: 'Activity loading', args: { periods: [], periodsState: 'loading' } };

export const ActivityWithError: Story = { name: 'Activity with error', args: { periods: [], periodsState: 'error' } };

export const Loading: Story = { args: { state: 'loading', connection: null, periods: [] } };

export const Invalid: Story = { args: { state: 'error', connection: null, periods: [] } };

export const NotFound: Story = { name: 'Not found', args: { state: 'not-found', connection: null, periods: [] } };

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };
