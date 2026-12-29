import { sampleImportDone, sampleImportRunning, sampleImportWithFailures } from '#fixtures/workspace';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ObsidianImportScreen } from './obsidian-import-screen';

const meta = {
  title: 'Screens/Obsidian import',
  component: ObsidianImportScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    state: 'ready',
    job: sampleImportDone,
    onRetryNote: logAction('onRetryNote'),
    onRetryFailed: logAction('onRetryFailed'),
    onRetry: logAction('onRetry'),
  },
  decorators: [
    (Story) => (
      <AppFrame section="imports" library={{ docCount: 6, imports: true }}>
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof ObsidianImportScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const InProgress: Story = { name: 'In progress', args: { job: sampleImportRunning } };

export const WithFailures: Story = { name: 'With failures', args: { job: sampleImportWithFailures } };

export const Empty: Story = { args: { job: null } };

export const Loading: Story = { args: { state: 'loading', job: null } };

export const Invalid: Story = { args: { state: 'error', job: null } };

export const Mobile: Story = {
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  args: { job: sampleImportWithFailures },
};
