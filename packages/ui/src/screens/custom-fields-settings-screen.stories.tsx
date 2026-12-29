import { listOptions, sampleFieldUsage } from '#fixtures/tasks';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { CustomFieldsSettingsScreen } from './custom-fields-settings-screen';

const meta = {
  title: 'Screens/Settings/Custom fields',
  component: CustomFieldsSettingsScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    state: 'ready',
    fields: sampleFieldUsage,
    lists: listOptions,
    onCreateField: logAction('onCreateField'),
    onUpdateField: logAction('onUpdateField'),
    onDeleteField: logAction('onDeleteField'),
    onRetry: logAction('onRetry'),
  },
  decorators: [
    (Story) => (
      <AppFrame section="settings">
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof CustomFieldsSettingsScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Empty: Story = { args: { fields: [] } };

export const Loading: Story = { args: { state: 'loading', fields: [] } };

export const Invalid: Story = { args: { state: 'error', fields: [] } };

export const SaveFailed: Story = {
  name: 'Error saving',
  args: { saveError: "Couldn't reach the server. Nothing was changed; try again." },
};

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };
