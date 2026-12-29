import { parentCandidates } from '#fixtures/organize';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ReparentDialog } from './reparent-dialog';

const meta = {
  title: 'Domain/ReparentDialog',
  component: ReparentDialog,
  args: {
    open: true,
    onOpenChange: logAction('onOpenChange'),
    mode: 'attach',
    task: { ref: 'TASK-114', title: 'Token limit per tool response', subtaskCount: 0 },
    candidates: parentCandidates,
    onAttach: logAction('onAttach'),
    onPromote: logAction('onPromote'),
  },
} satisfies Meta<typeof ReparentDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const MakeSubtask: Story = { name: 'Make subtask' };

export const WithChoice: Story = { name: 'With parent task chosen', args: { defaultParentRef: 'TASK-106' } };

export const TaskWithSubtasks: Story = {
  name: 'Task with subtasks',
  args: { task: { ref: 'TASK-118', title: 'Revision conflict in update_task', subtaskCount: 3 } },
};

export const Promote: Story = {
  args: {
    mode: 'promote',
    task: { ref: 'TASK-119', title: 'Conflict test with two tabs', subtaskCount: 0 },
    parent: { ref: 'TASK-118', title: 'Revision conflict in update_task' },
  },
};

export const Invalid: Story = {
  args: { defaultParentRef: 'TASK-106', error: 'TASK-106 changed while you were choosing. Choose again.' },
};

export const LoadingTasks: Story = {
  name: 'Loading tasks',
  args: { candidates: [], loading: true, onQueryChange: logAction('onQueryChange') },
};

export const WithMoreToLoad: Story = {
  name: 'With more to load',
  args: { hasMore: true, onQueryChange: logAction('onQueryChange'), onLoadMore: logAction('onLoadMore') },
};

export const LoadingMore: Story = {
  name: 'Loading more',
  args: { hasMore: true, loadingMore: true, onQueryChange: logAction('onQueryChange'), onLoadMore: logAction('onLoadMore') },
};

export const LoadMoreFailed: Story = {
  name: 'Error loading more',
  args: { hasMore: true, loadMoreError: true, onQueryChange: logAction('onQueryChange'), onLoadMore: logAction('onLoadMore') },
};

export const SearchNoResult: Story = {
  name: 'Search with no result',
  args: { candidates: [], onQueryChange: logAction('onQueryChange') },
};
