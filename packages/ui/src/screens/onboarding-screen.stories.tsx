import { MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { OnboardingScreen } from './onboarding-screen';

const meta = {
  title: 'Screens/First-time setup',
  component: OnboardingScreen,
  parameters: { layout: 'fullscreen' },
  args: { status: 'idle', onSubmit: logAction('onSubmit') },
} satisfies Meta<typeof OnboardingScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Invalid: Story = {
  args: {
    formError: 'An account already exists on this server. Sign in with it; Physalis has only one workspace for now.',
    errors: { email: 'This email already has an account. Use Sign in.' },
    defaultValues: { name: 'John Doe', email: 'john@example.com', workspace: 'Physalis' },
  },
};

export const Creating: Story = { args: { status: 'submitting' } };

export const ComGoogle: Story = { name: 'Com Google', args: { google: { onContinue: logAction('onGoogle') } } };

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };
