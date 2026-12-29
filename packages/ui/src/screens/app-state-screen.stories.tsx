import { MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { AppStateScreen } from './app-state-screen';

const meta = {
  title: 'Screens/App states',
  component: AppStateScreen,
  parameters: { layout: 'fullscreen' },
  args: { kind: 'initial-loading', onRetry: logAction('onRetry') },
} satisfies Meta<typeof AppStateScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const InitialLoading: Story = { name: 'Initial loading' };

export const ServerUnavailable: Story = {
  name: 'Server unavailable',
  args: { kind: 'server-unavailable', nextRetryInSeconds: 12 },
};

export const SessionExpired: Story = { name: 'Session expired', args: { kind: 'session-expired' } };

export const InitialLoadingOnMobile: Story = { name: 'Initial loading on mobile', globals: MOBILE_GLOBALS, tags: ['mobile'] };

export const ServerUnavailableOnMobile: Story = {
  name: 'Server unavailable on mobile',
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  args: { kind: 'server-unavailable', nextRetryInSeconds: 12 },
};
