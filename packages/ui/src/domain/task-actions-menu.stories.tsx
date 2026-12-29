import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { TaskActionsMenu } from './task-actions-menu';

const meta = {
  title: 'Domain/TaskActionsMenu',
  component: TaskActionsMenu,
  args: { taskRef: 'TASK-104', onOpen: logAction('onOpen'), onDelete: logAction('onDelete') },
  decorators: [
    (Story) => (
      <div className="flex h-40 justify-end p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof TaskActionsMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Open: Story = { args: { defaultOpen: true } };

export const DeleteOnly: Story = {
  name: 'Delete only',
  render: (args) => <TaskActionsMenu taskRef={args.taskRef} onDelete={args.onDelete} defaultOpen />,
};
