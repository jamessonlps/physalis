import {
  NOW,
  appliedPlan,
  conflictPlan,
  expiredPlan,
  failedPlan,
  pendingArchivePlan,
  pendingBulkPlan,
  pendingMovePlan,
  rejectedPlan,
} from '#fixtures/organize';

import { MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { PlanReview } from './plan-review';

const meta = {
  title: 'Domain/PlanReview',
  component: PlanReview,
  args: {
    plan: pendingMovePlan,
    now: NOW,
    onApprove: logAction('onApprove'),
    onReject: logAction('onReject'),
    onRetry: logAction('onRetry'),
  },
  decorators: [
    (Story) => (
      <div className="max-w-3xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof PlanReview>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const BatchChange: Story = { name: 'Bulk update', args: { plan: pendingBulkPlan } };

export const Archive: Story = { args: { plan: pendingArchivePlan } };

export const Approving: Story = { args: { deciding: 'approve' } };

export const Applied: Story = { args: { plan: appliedPlan } };

export const Refused: Story = { args: { plan: rejectedPlan } };

export const Expired: Story = { args: { plan: expiredPlan } };

export const ReviewConflict: Story = { name: 'Revision conflict', args: { plan: conflictPlan } };

export const Failed: Story = { args: { plan: failedPlan } };

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'], args: { plan: conflictPlan } };
