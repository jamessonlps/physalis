import { pullRequestRows, pullRequestRowsMany, pullRequestRowsWithNotices, pullRequestsNow } from '#fixtures/pull-requests';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { PullRequestChips } from './pull-request-chips';

const meta = {
  title: 'Domain/PullRequestChips',
  component: PullRequestChips,
  parameters: { layout: 'padded' },
  args: { items: pullRequestRows, now: pullRequestsNow, max: 4 },
  decorators: [
    (Story) => (
      <div className="max-w-xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof PullRequestChips>;

export default meta;
type Story = StoryObj<typeof meta>;

export const AllFourStates: Story = { name: 'The four states' };

export const WithWarnings: Story = { name: 'With warnings', args: { items: pullRequestRowsWithNotices, max: 5 } };

export const MoreThanThree: Story = { name: 'More than three', args: { items: pullRequestRowsMany, max: 3, onShowMore: logAction('onShowMore') } };
