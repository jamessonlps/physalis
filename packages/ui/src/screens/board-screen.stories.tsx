import { useState } from 'react';

import type { ListViewOptions } from '#lib/domain';
import { backendStatusItems, coloredGroups, toStatus, useStatusEditorDemo, videoStatusItems } from '#fixtures/statuses';
import {
  TODAY,
  defaultView,
  emptyGroups,
  sampleFields,
  sampleGroups,
  sampleGroupsRich,
  sampleList,
  sampleTags,
  statuses,
} from '#fixtures/tasks';

import {
  bucketsByArea,
  bucketsByAssignee,
  bucketsByTagFirst,
  bucketsByType,
  organizeFields,
  originBoardView,
  originListView,
  savedBoardView,
  savedListView,
} from '#fixtures/organize';
import { fieldGroupBy } from '#lib/organize';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { BoardScreen, type BoardScreenProps } from './board-screen';

function Interactive(props: BoardScreenProps) {
  const [view, setView] = useState<ListViewOptions>(props.view);
  return (
    <BoardScreen
      {...props}
      view={view}
      onViewChange={(patch) => {
        setView((current) => ({ ...current, ...patch }));
        props.onViewChange(patch);
      }}
    />
  );
}

const meta = {
  title: 'Screens/Board',
  component: BoardScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    state: 'ready',
    list: sampleList,
    groups: sampleGroups,
    statuses,
    view: defaultView,
    today: TODAY,
    openTaskRef: null,
    onViewChange: logAction('onViewChange'),
    onOpenTask: logAction('onOpenTask'),
    onMoveTask: logAction('onMoveTask'),
    onCreateTask: logAction('onCreateTask'),
    onRetry: logAction('onRetry'),
  },
  render: (args) => <Interactive {...args} />,
  decorators: [
    (Story) => (
      <AppFrame section="list" activeListId="l-backend">
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof BoardScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const SortedByDueDate: Story = {
  name: 'Sorted by due date',
  args: { view: { ...defaultView, sort: 'due' } },
};

export const Empty: Story = { args: { groups: emptyGroups, list: { ...sampleList, openCount: 0 } } };

export const Loading: Story = { args: { state: 'loading', groups: [] } };

export const Invalid: Story = { args: { state: 'error', groups: [] } };

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };

export const WithTagsAndFields: Story = {
  name: 'With tags and fields',
  args: {
    groups: sampleGroupsRich,
    tags: sampleTags,
    fields: sampleFields.slice(0, 3),
    view: { ...defaultView, cardFieldIds: ['field-area', 'field-effort'] },
    onToggleFavorite: logAction('onToggleFavorite'),
  },
};

const richArgs = { groups: sampleGroupsRich, tags: sampleTags, fields: organizeFields } as const;

export const GroupedByField: Story = {
  name: 'Grouped by field',
  args: {
    ...richArgs,
    buckets: bucketsByArea,
    view: { ...defaultView, groupBy: fieldGroupBy('field-area'), cardFieldIds: ['field-effort'] },
    onMoveToBucket: logAction('onMoveToBucket'),
  },
};

export const GroupedByType: Story = {
  name: 'Grouped by type',
  args: { ...richArgs, buckets: bucketsByType, view: { ...defaultView, groupBy: 'type' }, onMoveToBucket: logAction('onMoveToBucket') },
};

export const GroupedByAssignee: Story = {
  name: 'Grouped by assignee',
  args: { ...richArgs, buckets: bucketsByAssignee, view: { ...defaultView, groupBy: 'assignee' }, onMoveToBucket: logAction('onMoveToBucket') },
};

export const GroupedByTag: Story = {
  name: 'Grouped by tag',
  args: { ...richArgs, buckets: bucketsByTagFirst, view: { ...defaultView, groupBy: 'tag' }, onMoveToBucket: logAction('onMoveToBucket') },
};

export const CardFields: Story = {
  name: 'Card fields',
  args: { ...richArgs, view: { ...defaultView, cardFieldIds: ['field-effort', 'field-area', 'field-client'] } },
};

export const WithViews: Story = {
  name: 'View with unsaved changes',
  args: {
    ...richArgs,
    buckets: bucketsByType,
    view: { ...defaultView, groupBy: 'type', cardFieldIds: ['field-area'] },
    onMoveToBucket: logAction('onMoveToBucket'),
    views: {
      views: [originBoardView, originListView, savedListView, savedBoardView],
      activeId: 'board',
      dirty: true,
      onSave: logAction('onSave'),
      onDiscard: logAction('onDiscard'),
      onSaveAsNew: logAction('onSaveAsNew'),
      onCreate: logAction('onCreate'),
      onRename: logAction('onRename'),
      onDuplicate: logAction('onDuplicate'),
      onDelete: logAction('onDelete'),
    },
  },
};

export const GroupedOnMobile: Story = {
  name: 'Grouped by field on mobile',
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  args: { ...richArgs, buckets: bucketsByArea, view: { ...defaultView, groupBy: fieldGroupBy('field-area') } },
};

export const WithBlocks: Story = {
  name: 'With blocked tasks',
  args: {
    groups: sampleGroups.map((group, groupIndex) => ({
      ...group,
      tasks: group.tasks.map((task, index) =>
        groupIndex === 0 && index === 1 ? { ...task, blockedBy: 2 } : groupIndex === 1 && index === 0 ? { ...task, blocking: 3 } : task,
      ),
    })),
  },
};

function BoardWithStatusEditor(props: BoardScreenProps & { initial: typeof backendStatusItems }) {
  const { initial, ...rest } = props;
  const statusEditor = useStatusEditorDemo(initial);
  const groups = coloredGroups(statusEditor.statuses);
  return <Interactive {...rest} groups={groups} statuses={statusEditor.statuses.map(toStatus)} statusEditor={statusEditor} />;
}

export const WithStatusEditor: Story = {
  name: 'With status editor',
  args: { onToggleFavorite: logAction('onToggleFavorite') },
  render: (args) => <BoardWithStatusEditor {...args} initial={backendStatusItems} />,
};

export const WithStatusEditorForVideo: Story = {
  name: 'With status editor: content to video',
  render: (args) => <BoardWithStatusEditor {...args} initial={videoStatusItems} />,
};

export const StatusWithColor: Story = {
  name: 'Status with color',
  args: { groups: coloredGroups(backendStatusItems), statuses: backendStatusItems.map(toStatus) },
};

export const WithStatusEditorOnMobile: Story = {
  name: 'With status editor on mobile',
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  render: (args) => <BoardWithStatusEditor {...args} initial={backendStatusItems} />,
};

export const WithDelete: Story = { name: 'With Delete', args: { onDeleteTask: logAction('onDeleteTask') } };
