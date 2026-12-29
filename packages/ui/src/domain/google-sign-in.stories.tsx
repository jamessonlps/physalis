import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { GoogleSignIn } from './google-sign-in';

const meta = {
  title: 'Domain/GoogleSignIn',
  component: GoogleSignIn,
  decorators: [
    (Story) => (
      <div className="max-w-sm">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof GoogleSignIn>;

export default meta;
type Story = StoryObj<typeof meta>;

export const On: Story = { args: { onContinue: logAction('onContinue') } };

export const ComingSoon: Story = { name: 'Coming soon' };

export const Redirecting: Story = { args: { onContinue: logAction('onContinue'), pending: true } };
