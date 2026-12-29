import { Button } from '#components/button';
import { SEARCH_DEGRADED_EMPTY } from '#lib/search';

import type { Meta, StoryObj } from '../storybook/csf';
import { EmptyState } from './empty-state';

const meta = {
  title: 'Domain/EmptyState',
  component: EmptyState,
  args: {
    kind: 'empty',
    title: 'No tasks in this list',
    description: 'Create the first task or ask an agent to import your notes.',
    action: <Button size="sm">Create task</Button>,
  },
} satisfies Meta<typeof EmptyState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};

export const NoResults: Story = {
  name: 'No results',
  args: {
    kind: 'no-results',
    title: 'Nothing found for "pgvector"',
    description: 'Check the spelling or search by a ref, such as TASK-118.',
    action: undefined,
  },
};

export const AllUpToDate: Story = {
  name: 'All caught up',
  args: {
    kind: 'done',
    title: 'Nothing overdue or due today',
    description: 'When a task is due today, it appears here.',
    action: undefined,
  },
};

export const Invalid: Story = {
  args: {
    kind: 'error',
    title: "The list didn't load",
    description: 'Nothing was changed. Try again.',
    action: (
      <Button size="sm" variant="outline">
        Try again
      </Button>
    ),
  },
};

export const DegradedSearch: Story = {
  name: 'Degraded search',
  args: {
    kind: 'degraded',
    title: 'Nothing found for "pgvector"',
    description: SEARCH_DEGRADED_EMPTY,
    action: undefined,
  },
};

export const Compact: Story = { args: { size: 'sm' } };

export const NoPermission: Story = {
  name: 'No permission',
  args: {
    kind: 'forbidden',
    title: 'This list is read-only for agents',
    description: 'Codex can read but not write here. To import, authorize a creation session with this folder as the destination.',
    action: undefined,
  },
};
