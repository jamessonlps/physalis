import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { AnswerActions } from './answer-actions';

const meta = {
  title: 'Domain/AnswerActions',
  component: AnswerActions,
  args: {
    onCopy: logAction('onCopy'),
    onSaveAsDoc: logAction('onSaveAsDoc'),
    onSaveAsTask: logAction('onSaveAsTask'),
    onRate: logAction('onRate'),
  },
  decorators: [
    (Story) => (
      <div className="min-h-96 max-w-chat">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AnswerActions>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const RatedGood: Story = { name: 'Rated as good', args: { feedback: { rating: 'up' } } };

export const RatedBad: Story = {
  name: 'Rated as bad',
  args: { feedback: { rating: 'down', reason: 'wrong-source' } },
};

export const RatingReason: Story = {
  name: 'Reason for the rating',
  args: { defaultFeedbackOpen: true },
};

export const CopyAndRateOnly: Story = {
  name: 'Copy and rate only',
  render: (args) => <AnswerActions onCopy={args.onCopy} onRate={args.onRate} />,
};
