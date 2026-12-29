import { NOW, sampleNotifications } from '#fixtures/tasks';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { NotificationsScreen } from './notifications-screen';

const meta = {
  title: 'Screens/Notifications',
  component: NotificationsScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    state: 'ready',
    notifications: sampleNotifications.filter((item) => !item.recovered),
    now: NOW,
    onMarkRead: logAction('onMarkRead'),
    onMarkAllRead: logAction('onMarkAllRead'),
    onOpenTask: logAction('onOpenTask'),
    onRetry: logAction('onRetry'),
  },
  decorators: [
    (Story) => (
      <AppFrame section={null}>
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof NotificationsScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const RecoveredReminders: Story = {
  name: 'Recovered reminders',
  args: { notifications: sampleNotifications },
};

export const AllRead: Story = {
  name: 'All read',
  args: { notifications: sampleNotifications.map((item) => ({ ...item, read: true })) },
};

export const WithMoreToLoad: Story = {
  name: 'With more to load',
  args: { hasMore: true, onLoadMore: logAction('onLoadMore') },
};

export const LoadingMore: Story = {
  name: 'Loading more',
  args: { hasMore: true, loadingMore: true, onLoadMore: logAction('onLoadMore') },
};

export const LoadMoreFailed: Story = {
  name: 'Error loading more',
  args: { hasMore: true, loadMoreError: true, onLoadMore: logAction('onLoadMore') },
};

export const MoreUnreadThanPage: Story = {
  name: 'More unread than the page',
  args: { hasMore: true, unread: 37, onLoadMore: logAction('onLoadMore') },
};

export const Empty: Story = { args: { notifications: [] } };

export const Loading: Story = { args: { state: 'loading', notifications: [] } };

export const Invalid: Story = { args: { state: 'error', notifications: [] } };

export const Mobile: Story = {
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  args: { notifications: sampleNotifications },
};
