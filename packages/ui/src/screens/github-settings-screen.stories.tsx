import {
  githubCredentialMissing,
  githubCredentialOk,
  githubCredentialPending,
  githubCredentialRejected,
  githubCredentialUnreadable,
} from '#fixtures/pull-requests';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { GithubSettingsScreen } from './github-settings-screen';

const meta = {
  title: 'Screens/Settings/GitHub',
  component: GithubSettingsScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    state: 'ready',
    credential: githubCredentialOk,
    onSave: logAction('onSave'),
    onRemove: logAction('onRemove'),
    onRetry: logAction('onRetry'),
  },
  decorators: [
    (Story) => (
      <AppFrame section="settings">
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof GithubSettingsScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Connected: Story = {};

export const NoToken: Story = { name: 'No token', args: { credential: githubCredentialMissing } };

export const Checking: Story = { args: { credential: githubCredentialPending } };

export const Refused: Story = { args: { credential: githubCredentialRejected } };

export const Unreadable: Story = { name: 'Unreadable', args: { credential: githubCredentialUnreadable } };

export const Saving: Story = { args: { saving: true } };

export const WithError: Story = { name: 'With error', args: { error: "The token wasn't saved. Nothing was changed. Try again." } };

export const NoSecretsKey: Story = { name: 'Without the secrets key', args: { secretsKeyMissing: true } };

export const UnreadableWithoutKey: Story = { name: 'Unreadable without the secrets key', args: { credential: githubCredentialUnreadable, secretsKeyMissing: true } };

export const Loading: Story = { args: { state: 'loading', credential: null } };

export const Invalid: Story = { args: { state: 'error', credential: null } };

export const OnMobile: Story = { name: 'On mobile', globals: MOBILE_GLOBALS, tags: ['mobile'] };
