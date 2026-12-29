import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { AccountSettingsScreen } from './account-settings-screen';

const meta = {
  title: 'Screens/Settings/Account',
  component: AccountSettingsScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    state: 'ready',
    account: { name: 'John Doe', email: 'john@example.com', timeZone: 'America/Sao_Paulo', locale: 'en' },
    onSaveProfile: logAction('onSaveProfile'),
    onChangePassword: logAction('onChangePassword'),
    onRetry: logAction('onRetry'),
  },
  decorators: [
    (Story) => (
      <AppFrame section="settings">
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof AccountSettingsScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Invalid: Story = {
  args: { passwordError: { field: 'current', message: 'The current password is wrong. Nothing was changed.' } },
};

export const Saving: Story = { args: { profileStatus: 'saving', passwordStatus: 'saving' } };

export const Loading: Story = { args: { state: 'loading', account: null } };

export const NotLoaded: Story = { name: "Didn't load", args: { state: 'error', account: null } };

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };

export const TimezoneOutsideList: Story = {
  name: 'Time zone not in the list',
  args: { account: { name: 'John Doe', email: 'john@example.com', timeZone: 'Asia/Tokyo', locale: 'en' } },
};

export const CurrentPasswordRejectedInProfile: Story = {
  name: 'Current password rejected on the profile',
  args: { profileError: { field: 'currentPassword', message: 'The current password is wrong. Nothing was changed.' } },
};
