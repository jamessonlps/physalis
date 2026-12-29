import { MyWorkScreen } from '@physalis/ui';
import { createFileRoute, useNavigate } from '@tanstack/react-router';

import { weekEndOf, weekStartFromParam, weekStartOf } from '../../api/mappers/my-work-week';
import { useRowUpdate } from '../../containers/use-task-actions';
import { useTaskNavigation } from '../../containers/use-task-navigation';
import { screenStateOf, useClock, useMyWork, useMyWorkCollapsed, useRetry } from '../../data/hooks';

interface MyWorkSearch {
  week?: string | undefined;
}

const EMPTY_BLOCK = { spaces: [], count: 0, total: 0 };

export const Route = createFileRoute('/_app/')({
  validateSearch: (search: Record<string, unknown>): MyWorkSearch => {
    const week = search['week'];
    return typeof week === 'string' && week.trim() !== '' ? { week: week.trim() } : {};
  },
  component: MyWorkRoute,
});

function MyWorkRoute() {
  const { week, task } = Route.useSearch();
  const { today } = useClock();
  const weekStart = weekStartFromParam(week, today);
  const work = useMyWork(weekStart);
  const [collapsed, setCollapsed] = useMyWorkCollapsed();
  const navigate = useNavigate({ from: '/' });
  const { openTask } = useTaskNavigation();
  const updateTask = useRowUpdate();
  const retry = useRetry();

  return (
    <MyWorkScreen
      state={screenStateOf(work)}
      today={today}
      weekStart={weekStart}
      weekEnd={weekEndOf(weekStart)}
      overdue={work.data?.overdue ?? EMPTY_BLOCK}
      week={work.data?.week ?? EMPTY_BLOCK}
      done={work.data?.done ?? EMPTY_BLOCK}
      collapsed={collapsed}
      onCollapsedChange={setCollapsed}
      onWeekChange={(next) => {
        void navigate({ search: (previous) => ({ ...previous, week: next === weekStartOf(today) ? undefined : next }) });
      }}
      openTaskRef={task ?? null}
      onOpenTask={openTask}
      onChangeTask={updateTask}
      onRetry={retry}
    />
  );
}
