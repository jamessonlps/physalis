import { NOW, sampleActivity, sampleComments } from '#fixtures/tasks';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { CommentThread } from './comment-thread';

const meta = {
  title: 'Domain/CommentThread',
  component: CommentThread,
  args: {
    comments: sampleComments,
    activity: sampleActivity,
    now: NOW,
    onEditComment: logAction('onEditComment'),
    onDeleteComment: logAction('onDeleteComment'),
    onOpenRef: logAction('onOpenRef'),
  },
  decorators: [
    (Story) => (
      <div className="max-w-xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof CommentThread>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const CommentsOnly: Story = { name: 'Comments only', args: { defaultFilter: 'comments' } };

export const ActivityOnly: Story = { name: 'Activity only', args: { defaultFilter: 'activity' } };

export const NoComments: Story = { name: 'No comments', args: { comments: [], defaultFilter: 'comments' } };

export const ReadOnly: Story = {
  name: 'Read-only',
  render: (args) => <CommentThread comments={args.comments} activity={args.activity} now={args.now} />,
};
