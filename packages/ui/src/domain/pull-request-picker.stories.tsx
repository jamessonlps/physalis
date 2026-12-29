import { pullRequestRows, pullRequestRowsWithNotices, pullRequestsNow } from '#fixtures/pull-requests';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { PullRequestPicker } from './pull-request-picker';

const meta = {
  title: 'Domain/PullRequestPicker',
  component: PullRequestPicker,
  parameters: { layout: 'padded' },
  args: {
    items: pullRequestRows,
    now: pullRequestsNow,
    defaultOpen: true,
    onLink: async (text: string) => {
      logAction('onLink')(text);
      return Promise.resolve(text.includes('github.com') || text.includes('#') ? null : 'Paste the link of a GitHub pull request.');
    },
    onUnlink: logAction('onUnlink'),
    children: (
      <button type="button" className="h-8 rounded-md border border-border px-2 text-sm">
        Edit pull requests
      </button>
    ),
  },
  decorators: [
    (Story) => (
      <div className="h-136">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof PullRequestPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ComPullRequests: Story = { name: 'Com pull requests' };

export const NoPullRequests: Story = { name: 'No pull requests', args: { items: [] } };

export const WithWarnings: Story = { name: 'With warnings', args: { items: pullRequestRowsWithNotices } };

export const OffOnly: Story = { name: 'Unlink only', args: { onLink: undefined } };
