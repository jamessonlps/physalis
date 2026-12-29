import { MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { SignInScreen } from './sign-in-screen';

const meta = {
  title: 'Screens/Sign in',
  component: SignInScreen,
  parameters: { layout: 'fullscreen' },
  args: { status: 'idle', onSubmit: logAction('onSubmit'), firstAccessTo: { kind: 'onboarding' } },
} satisfies Meta<typeof SignInScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Invalid: Story = { args: { error: 'invalid-credentials', defaultEmail: 'john@example.com' } };

export const ManyAttempts: Story = {
  name: 'Too many attempts',
  args: { error: 'too-many-attempts', retryAfterMinutes: 5, defaultEmail: 'john@example.com' },
};

export const Loading: Story = { args: { status: 'submitting', defaultEmail: 'john@example.com' } };

export const ComGoogle: Story = { name: 'Com Google', args: { google: { onContinue: logAction('onGoogle') } } };

export const GoogleComingSoon: Story = { name: 'Google coming soon', args: { google: {} } };

export const GoogleFailed: Story = {
  name: 'Google error',
  render: (args) => (
    <SignInScreen
      status={args.status}
      onSubmit={args.onSubmit}
      google={{ onContinue: logAction('onGoogle') }}
      googleError="This Google account isn't linked to any account here."
    />
  ),
};

export const NoFirstAccess: Story = {
  name: 'No first-time setup',
  render: (args) => <SignInScreen status={args.status} onSubmit={args.onSubmit} />,
};

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };

export const MobileWithGoogle: Story = {
  name: 'Mobile with Google',
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  args: { google: { onContinue: logAction('onGoogle') } },
};
