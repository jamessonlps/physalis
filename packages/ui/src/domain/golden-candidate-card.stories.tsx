import { goldenAccepted, goldenNoSource, goldenRejected, goldenWrongSource } from '#fixtures/golden';
import { goldenDecisionErrorText } from '#lib/golden';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { GoldenCandidateCard } from './golden-candidate-card';

const meta = {
  title: 'Domain/GoldenCandidateCard',
  component: GoldenCandidateCard,
  args: { item: goldenWrongSource, onDecide: logAction('onDecide') },
  decorators: [
    (Story) => (
      <div className="max-w-3xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof GoldenCandidateCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Pending: Story = {};

export const FixingTheCause: Story = { name: 'Fixing the cause', args: { defaultCause: 'context', defaultNote: 'It should have read the whole list.' } };

export const Saving: Story = { args: { deciding: 'accept' } };

export const DecideFailed: Story = { name: 'Error when deciding', args: { error: goldenDecisionErrorText('failed', '4bf92f3577b34da6a3ce929d0e0e4736') } };

export const AlreadyDecided: Story = { name: 'Already decided', args: { error: goldenDecisionErrorText('decided') } };

export const Accepted: Story = { args: { item: goldenAccepted } };

export const Rejected: Story = { args: { item: goldenRejected } };

export const AnswerWithoutSource: Story = { name: 'Answer with no source', args: { item: goldenNoSource } };
