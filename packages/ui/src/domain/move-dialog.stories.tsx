import { moveDestinations, moveSubjects, moveSubjectsBatch, moveSubjectsSimple } from '#fixtures/organize';
import { sampleSpaces } from '#fixtures/tasks';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { MoveDialog } from './move-dialog';

const meta = {
  title: 'Domain/MoveDialog',
  component: MoveDialog,
  args: {
    open: true,
    onOpenChange: logAction('onOpenChange'),
    subjects: moveSubjects,
    spaces: sampleSpaces,
    destinations: moveDestinations,
    currentListId: 'l-backend',
    onMove: logAction('onMove'),
  },
} satisfies Meta<typeof MoveDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const SameStatuses: Story = { name: 'Destination with the same statuses', args: { defaultListId: 'l-interface' } };

export const StatusMapping: Story = { name: 'Status mapping', args: { defaultListId: 'l-brain' } };

export const NoGroupInTarget: Story = {
  name: 'Destination without all the groups',
  args: { defaultListId: 'l-ideas' },
};

export const SameList: Story = { name: 'Same list', args: { defaultListId: 'l-backend' } };

export const MultipleTasks: Story = { name: 'Multiple tasks', args: { subjects: moveSubjectsBatch, defaultListId: 'l-renovation' } };

export const NoSubtasks: Story = { name: 'Task without subtasks', args: { subjects: moveSubjectsSimple, defaultListId: 'l-brain' } };

export const Moving: Story = { args: { defaultListId: 'l-brain', pending: true } };

export const Invalid: Story = {
  args: { defaultListId: 'l-brain', error: "The destination list didn't respond. The tasks are still in Backend. Try again." },
};
