import { sampleSpaces } from '#fixtures/tasks';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { SaveAnswerDialog } from './save-answer-dialog';

const meta = {
  title: 'Domain/SaveAnswerDialog',
  component: SaveAnswerDialog,
  args: {
    open: true,
    onOpenChange: logAction('onOpenChange'),
    kind: 'doc',
    spaces: sampleSpaces,
    defaultTitle: 'How hybrid search will work',
    defaultTarget: { kind: 'list', id: 'l-brain' },
    onSave: logAction('onSave'),
  },
} satisfies Meta<typeof SaveAnswerDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const SaveAsDoc: Story = { name: 'Save as doc' };

export const SaveAsTask: Story = {
  name: 'Save as task',
  args: { kind: 'task', defaultTitle: 'Tasks with no assignee in Backend', defaultTarget: { kind: 'list', id: 'l-backend' } },
};

export const NoTargetChosen: Story = { name: 'No destination chosen', args: { defaultTarget: null } };

export const Saving: Story = { args: { pending: true } };

export const SaveFailed: Story = {
  name: 'Error saving',
  args: { error: 'The chosen list no longer exists. Choose another destination.' },
};
