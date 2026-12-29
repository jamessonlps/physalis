import { useState } from 'react';

import {
  MY_WORK_NEXT_WEEK_END,
  MY_WORK_NEXT_WEEK_START,
  MY_WORK_WEEK_END,
  MY_WORK_WEEK_START,
  TODAY,
  myWorkCutWeek,
  myWorkDone,
  myWorkNextWeek,
  myWorkOverdue,
  myWorkWeek,
} from '#fixtures/tasks';
import { collapseAllGroups, WORK_COLLAPSED_DEFAULT } from '#lib/my-work';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { MyWorkScreen, type MyWorkScreenProps } from './my-work-screen';

const EMPTY_BLOCK = { spaces: [], count: 0, total: 0 };

function WithState(args: MyWorkScreenProps) {
  const [collapsed, setCollapsed] = useState(args.collapsed);
  return (
    <MyWorkScreen
      {...args}
      collapsed={collapsed}
      onCollapsedChange={(next) => {
        setCollapsed(next);
        args.onCollapsedChange(next);
      }}
    />
  );
}

const meta = {
  title: 'Screens/My work',
  component: MyWorkScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    state: 'ready',
    today: TODAY,
    weekStart: MY_WORK_WEEK_START,
    weekEnd: MY_WORK_WEEK_END,
    overdue: myWorkOverdue,
    week: myWorkWeek,
    done: myWorkDone,
    collapsed: WORK_COLLAPSED_DEFAULT,
    onCollapsedChange: logAction('onCollapsedChange'),
    onWeekChange: logAction('onWeekChange'),
    openTaskRef: null,
    onOpenTask: logAction('onOpenTask'),
    onChangeTask: logAction('onChangeTask'),
    onRetry: logAction('onRetry'),
  },
  render: (args) => <WithState {...args} />,
  decorators: [
    (Story) => (
      <AppFrame section="my-work" banner>
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof MyWorkScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const AllCollapsed: Story = {
  name: 'All collapsed',
  args: { collapsed: collapseAllGroups(WORK_COLLAPSED_DEFAULT, [myWorkOverdue, myWorkWeek, myWorkDone]) },
};

export const DoneOpen: Story = {
  name: 'Done open',
  args: { collapsed: new Set<string>() },
};

export const OtherWeek: Story = {
  name: 'Other week',
  args: { weekStart: MY_WORK_NEXT_WEEK_START, weekEnd: MY_WORK_NEXT_WEEK_END, week: myWorkNextWeek, done: EMPTY_BLOCK },
};

export const TruncatedBlock: Story = {
  name: 'Cut-off block',
  args: { week: myWorkCutWeek },
};

export const WeekWithoutTasks: Story = {
  name: 'Week without open tasks',
  args: { overdue: EMPTY_BLOCK, week: EMPTY_BLOCK },
};

export const Empty: Story = { args: { overdue: EMPTY_BLOCK, week: EMPTY_BLOCK, done: EMPTY_BLOCK } };

export const Loading: Story = {
  args: { state: 'loading', overdue: EMPTY_BLOCK, week: EMPTY_BLOCK, done: EMPTY_BLOCK },
};

export const Invalid: Story = {
  args: { state: 'error', overdue: EMPTY_BLOCK, week: EMPTY_BLOCK, done: EMPTY_BLOCK },
};

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };
