import type { ChatToolCall } from '#lib/chat';

import type { Meta, StoryObj } from '../storybook/csf';
import { ToolCallTrace } from './tool-call-trace';

const done: ChatToolCall[] = [
  { id: '1', kind: 'search', label: 'Searched "pgvector" in tasks', resultCount: 4, status: 'done' },
  { id: '2', kind: 'read', label: 'Read TASK-135', status: 'done' },
];

const meta = {
  title: 'Domain/ToolCallTrace',
  component: ToolCallTrace,
  args: { calls: done },
  decorators: [
    (Story) => (
      <div className="max-w-chat">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ToolCallTrace>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Completed: Story = { name: 'Done' };

export const InProgress: Story = {
  name: 'In progress',
  args: {
    calls: [
      { id: '1', kind: 'search', label: 'Searched "pgvector" in tasks', resultCount: 4, status: 'done' },
      { id: '2', kind: 'read', label: 'Reading the 4 tasks', status: 'running' },
    ],
  },
};

export const WithFailure: Story = {
  name: 'With failure',
  args: {
    calls: [
      { id: '1', kind: 'search', label: 'Vector search', status: 'failed' },
      { id: '2', kind: 'search', label: 'Searched "pgvector" in docs', resultCount: 0, status: 'done' },
    ],
  },
};

export const Collapsed: Story = {
  args: {
    calls: [
      { id: '1', kind: 'search', label: 'Searched docs for "hybrid search"', resultCount: 3, status: 'done' },
      { id: '2', kind: 'search', label: 'Searched "p95" in tasks', resultCount: 2, status: 'done' },
      { id: '3', kind: 'read', label: 'Read TASK-135', status: 'done' },
      { id: '4', kind: 'read', label: 'Read TASK-130', status: 'done' },
      { id: '5', kind: 'write', label: 'Created the task "Measure p95"', status: 'done' },
    ],
  },
};

export const OneQuery: Story = {
  name: 'One lookup',
  args: { calls: [{ id: '1', kind: 'search', label: 'Searched tasks for "no assignee"', resultCount: 1, status: 'done' }] },
};
