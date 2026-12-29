import { goldenAccepted, goldenPending, goldenRejected } from '#fixtures/golden';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { GoldenReviewScreen } from './golden-review-screen';

const meta = {
  title: 'Screens/Settings/Golden set',
  component: GoldenReviewScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    state: 'ready',
    tab: 'pending',
    items: goldenPending,
    pendingCount: goldenPending.length,
    onDecide: logAction('onDecide'),
    onRetry: logAction('onRetry'),
  },
  decorators: [
    (Story) => (
      <AppFrame section="settings">
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof GoldenReviewScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Pending: Story = {};

export const NoPending: Story = { name: 'Nothing pending', args: { items: [], pendingCount: 0 } };

export const Accepted: Story = { args: { tab: 'accepted', items: [goldenAccepted] } };

export const Rejected: Story = { args: { tab: 'rejected', items: [goldenRejected] } };

export const Loading: Story = { args: { state: 'loading', items: [], pendingCount: null } };

export const NotLoaded: Story = { name: "Didn't load", args: { state: 'error', items: [], pendingCount: null } };

export const LoadingMore: Story = { name: 'Loading more', args: { hasMore: true, loadingMore: true, onLoadMore: logAction('onLoadMore') } };

export const Mobile: Story = { globals: MOBILE_GLOBALS, args: { hasMore: true, onLoadMore: logAction('onLoadMore') } };
