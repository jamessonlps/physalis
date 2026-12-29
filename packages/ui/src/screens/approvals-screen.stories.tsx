import { NOW, appliedPlan, conflictPlan, expiredPlan, rejectedPlan, pendingArchivePlan, pendingBulkPlan, pendingMovePlan, samplePlans } from '#fixtures/organize';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ApprovalsScreen } from './approvals-screen';

const meta = {
  title: 'Screens/Approvals',
  component: ApprovalsScreen,
  parameters: { layout: 'fullscreen' },
  args: { state: 'ready', plans: samplePlans, now: NOW, onRetry: logAction('onRetry') },
  decorators: [
    (Story) => (
      <AppFrame section="approvals" organization={{ pendingApprovals: 3 }} archived>
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof ApprovalsScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const PendingOnly: Story = { name: 'Pending only', args: { plans: [pendingMovePlan, pendingBulkPlan, pendingArchivePlan] } };

export const NothingPending: Story = {
  name: 'Nothing pending',
  args: { plans: [appliedPlan, rejectedPlan, expiredPlan, conflictPlan] },
};

export const Empty: Story = { args: { plans: [] } };

export const Loading: Story = { args: { state: 'loading', plans: [] } };

export const Invalid: Story = { args: { state: 'error', plans: [] } };

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };
