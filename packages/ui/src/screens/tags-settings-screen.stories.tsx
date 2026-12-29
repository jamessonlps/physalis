import { sampleTagUsage } from '#fixtures/tasks';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { TagsSettingsScreen } from './tags-settings-screen';

const meta = {
  title: 'Screens/Settings/Tags',
  component: TagsSettingsScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    state: 'ready',
    tags: sampleTagUsage,
    onCreateTag: logAction('onCreateTag'),
    onRenameTag: logAction('onRenameTag'),
    onChangeTagColor: logAction('onChangeTagColor'),
    onDeleteTag: logAction('onDeleteTag'),
    onRetry: logAction('onRetry'),
  },
  decorators: [
    (Story) => (
      <AppFrame section="settings">
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof TagsSettingsScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Empty: Story = { args: { tags: [] } };

export const Loading: Story = { args: { state: 'loading', tags: [] } };

export const SaveFailed: Story = {
  name: 'Error saving',
  args: { saveError: 'A tag with this name already exists. Nothing was changed.' },
};

export const Invalid: Story = { args: { state: 'error', tags: [] } };

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };
