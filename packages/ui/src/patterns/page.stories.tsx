import { TaskBoard } from '#domain/task-board';
import { TaskRow, TaskRowHeader } from '#domain/task-row';
import { TODAY, overdueWork, sampleGroups, statuses } from '#fixtures/tasks';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { Page } from './page';
import { PageHeader } from './page-header';
import { Section } from './section';

const meta = {
  title: 'Patterns/Page',
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="@container flex h-screen flex-col overflow-y-auto">
        <Story />
      </div>
    ),
  ],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  name: 'Default',
  render: () => (
    <Page header={<PageHeader title="My work" description="3 overdue tasks, across all lists." />}>
      <Section title="Overdue" count={overdueWork.length} tone="danger" hint="Due date before today, still open">
        <div className="border-t border-border">
          <TaskRowHeader />
          {overdueWork.map((item) => (
            <TaskRow
              key={item.task.id}
              task={item.task}
              statuses={statuses}
              today={TODAY}
              location={item.location}
              onOpen={logAction('onOpen')}
            />
          ))}
        </div>
      </Section>
    </Page>
  ),
};

export const NoMargins: Story = {
  name: 'No margins (board)',
  render: () => (
    <Page bleed header={<PageHeader title="Backend" meta="8 open tasks" />}>
      <TaskBoard
        groups={sampleGroups}
        reorderable
        today={TODAY}
        onOpenTask={logAction('onOpenTask')}
        onMoveTask={logAction('onMoveTask')}
      />
    </Page>
  ),
};
