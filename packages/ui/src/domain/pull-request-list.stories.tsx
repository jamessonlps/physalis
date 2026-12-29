import { pullRequestRows, pullRequestRowsWithNotices, pullRequestsNow } from '#fixtures/pull-requests';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { PullRequestList } from './pull-request-list';

const meta = {
  title: 'Domain/PullRequestList',
  component: PullRequestList,
  parameters: { layout: 'padded' },
  args: { items: pullRequestRows, now: pullRequestsNow, onUnlink: logAction('onUnlink') },
  decorators: [
    (Story) => (
      <div className="max-w-xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof PullRequestList>;

export default meta;
type Story = StoryObj<typeof meta>;

export const AllFourStates: Story = { name: 'The four states' };

export const WithWarnings: Story = { name: 'With warnings', args: { items: pullRequestRowsWithNotices } };

export const ReadOnly: Story = { name: 'Read-only', args: { onUnlink: undefined } };
