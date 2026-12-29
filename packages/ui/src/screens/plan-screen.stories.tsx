import { NOW, appliedPlan, conflictPlan, expiredPlan, failedPlan, pendingBulkPlan, pendingMovePlan, rejectedPlan } from '#fixtures/organize';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { PlanScreen } from './plan-screen';

const meta = {
  title: 'Screens/Agent plan',
  component: PlanScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    state: 'ready',
    plan: pendingMovePlan,
    requestedId: 'plan-move',
    now: NOW,
    onApprove: logAction('onApprove'),
    onReject: logAction('onReject'),
    onRetry: logAction('onRetry'),
  },
  decorators: [
    (Story) => (
      <AppFrame section="approvals" organization={{ pendingApprovals: 3 }} archived>
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof PlanScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const BatchChange: Story = { name: 'Bulk update', args: { plan: pendingBulkPlan } };

export const Approving: Story = { args: { deciding: 'approve' } };

export const Expired: Story = { args: { plan: expiredPlan } };

export const Applied: Story = { args: { plan: appliedPlan } };

export const Refused: Story = { args: { plan: rejectedPlan } };

export const ReviewConflict: Story = { name: 'Revision conflict', args: { plan: conflictPlan } };

export const ApplyFailed: Story = { name: 'Failed to apply', args: { plan: failedPlan } };

export const Loading: Story = { args: { state: 'loading', plan: null } };

export const Invalid: Story = { args: { state: 'error', plan: null } };

export const NotFound: Story = { name: 'Not found', args: { state: 'not-found', plan: null, requestedId: 'plan-xyz' } };

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'], args: { plan: conflictPlan } };
