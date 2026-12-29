import { CommandPalette } from '#domain/command-palette';
import {
  MY_WORK_WEEK_END,
  MY_WORK_WEEK_START,
  TODAY,
  listOptions,
  myWorkDone,
  myWorkOverdue,
  myWorkWeek,
  paletteDocs,
  paletteRecent,
  paletteTasks,
} from '#fixtures/tasks';
import { WORK_COLLAPSED_DEFAULT } from '#lib/my-work';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { MyWorkScreen } from './my-work-screen';

const meta = {
  title: 'Screens/Command palette',
  component: CommandPalette,
  parameters: { layout: 'fullscreen' },
  args: {
    open: true,
    onOpenChange: logAction('onOpenChange'),
    tasks: paletteTasks,
    docs: paletteDocs,
    lists: listOptions,
    recent: paletteRecent,
    onOpenTask: logAction('onOpenTask'),
    onOpenDoc: logAction('onOpenDoc'),
    onOpenList: logAction('onOpenList'),
    onCreateTask: logAction('onCreateTask'),
    createTaskHint: 'in Backend',
    onOpenSearch: logAction('onOpenSearch'),
    onShowShortcuts: logAction('onShowShortcuts'),
    listenForShortcut: false,
  },
  render: (args) => (
    <AppFrame section="my-work" commands>
      <MyWorkScreen
        state="ready"
        today={TODAY}
        weekStart={MY_WORK_WEEK_START}
        weekEnd={MY_WORK_WEEK_END}
        overdue={myWorkOverdue}
        week={myWorkWeek}
        done={myWorkDone}
        collapsed={WORK_COLLAPSED_DEFAULT}
        onCollapsedChange={logAction('onCollapsedChange')}
        onWeekChange={logAction('onWeekChange')}
        onOpenTask={logAction('onOpenTask')}
        onChangeTask={logAction('onChangeTask')}
      />
      <CommandPalette {...args} />
    </AppFrame>
  ),
} satisfies Meta<typeof CommandPalette>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const SearchingTask: Story = { name: 'Searching task', args: { defaultQuery: 'revis' } };

export const Empty: Story = { args: { defaultQuery: 'pgvector' } };

export const TasksAndDocs: Story = {
  name: 'Tasks and docs',
  args: { defaultQuery: 'revis', onQueryChange: logAction('onQueryChange'), tasks: paletteTasks.slice(0, 3), docs: paletteDocs },
};

export const DocRef: Story = {
  name: 'Doc ref',
  args: { defaultQuery: 'doc-99', onQueryChange: logAction('onQueryChange'), tasks: [], docs: [] },
};

export const SemanticUnavailable: Story = {
  name: 'Search by meaning unavailable',
  args: {
    defaultQuery: 'revis',
    onQueryChange: logAction('onQueryChange'),
    tasks: paletteTasks.slice(0, 3),
    docs: paletteDocs.slice(0, 1),
    degraded: true,
  },
};

export const SearchFailed: Story = {
  name: 'Search error',
  args: { defaultQuery: 'revis', onQueryChange: logAction('onQueryChange'), tasks: [], docs: [], error: true, onRetry: logAction('onRetry') },
};

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };
