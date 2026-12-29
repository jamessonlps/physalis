import { TaskRow, TaskRowHeader } from '#domain/task-row';
import { TODAY, statuses, todayWork } from '#fixtures/tasks';
import { Page } from '#patterns/page';
import { PageHeader } from '#patterns/page-header';
import { Section } from '#patterns/section';

import { logAction } from './csf';

export function SamplePage() {
  return (
    <Page header={<PageHeader title="My work" meta="Tuesday, Oct 27, 2026" />}>
      <Section title="For today" count={todayWork.length}>
        <div className="border-t border-border">
          <TaskRowHeader />
          {todayWork.map((item) => (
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
  );
}
