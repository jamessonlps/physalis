import { moveDestinations, moveSubjects, moveSubjectsBatch } from '#fixtures/organize';
import { sampleSpaces } from '#fixtures/tasks';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { MoveTaskScreen } from './move-task-screen';

const meta = {
  title: 'Screens/Move task',
  component: MoveTaskScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    state: 'ready',
    subjects: moveSubjects,
    requestedRef: 'TASK-118',
    spaces: sampleSpaces,
    destinations: moveDestinations,
    currentListId: 'l-backend',
    onMove: logAction('onMove'),
    onCancel: logAction('onCancel'),
    onRetry: logAction('onRetry'),
  },
  decorators: [
    (Story) => (
      <AppFrame section="list" activeListId="l-backend">
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof MoveTaskScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const StatusMapping: Story = { name: 'Status mapping', args: { defaultListId: 'l-brain' } };

export const MultipleTasks: Story = { name: 'Multiple tasks', args: { subjects: moveSubjectsBatch, defaultListId: 'l-renovation' } };

export const MoveFailed: Story = {
  name: 'Error moving',
  args: { defaultListId: 'l-brain', error: "The destination list didn't respond. The task is still in Backend. Try again." },
};

export const Moving: Story = { args: { defaultListId: 'l-brain', pending: true } };

export const Loading: Story = { args: { state: 'loading', subjects: [] } };

export const Invalid: Story = { args: { state: 'error', subjects: [] } };

export const NotFound: Story = { name: 'Not found', args: { state: 'not-found', subjects: [], requestedRef: 'TASK-999' } };

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'], args: { defaultListId: 'l-brain' } };
