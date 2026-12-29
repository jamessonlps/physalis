import {
  MY_WORK_WEEK_END,
  MY_WORK_WEEK_START,
  TODAY,
  listOptions,
  myWorkDone,
  myWorkOverdue,
  myWorkWeek,
} from '#fixtures/tasks';
import { WORK_COLLAPSED_DEFAULT } from '#lib/my-work';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { MyWorkScreen } from './my-work-screen';
import { QuickCaptureScreen } from './quick-capture-screen';

const meta = {
  title: 'Screens/Quick capture',
  component: QuickCaptureScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    open: true,
    onOpenChange: logAction('onOpenChange'),
    lists: listOptions,
    defaultListId: 'l-backend',
    today: TODAY,
    onSubmit: logAction('onSubmit'),
    listenForShortcut: false,
  },
  decorators: [
    (Story) => (
      <AppFrame section="my-work">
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
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof QuickCaptureScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Invalid: Story = {
  args: { error: 'The list Backend was archived while you were typing. Choose another list; nothing was created.' },
};

export const NoList: Story = { name: 'No list', args: { lists: [], defaultListId: null } };

export const Uploading: Story = { args: { pending: true } };

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };
