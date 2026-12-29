import { useEffect, useState } from 'react';

import {
  bucketsByArea,
  bucketsByAssignee,
  bucketsByTag,
  bucketsByType,
  columnsWithFields,
  organizeFields,
  originBoardView,
  originListView,
  savedBoardView,
  savedListView,
} from '#fixtures/organize';
import { backendStatusItems, coloredGroups, toStatus, useStatusEditorDemo } from '#fixtures/statuses';
import { aiFilterPhrase, sampleAdvancedFilter, sampleAiFilter } from '#fixtures/workspace';
import type { FilterAi, FilterGroup, ListViewOptions, TaskGroup } from '#lib/domain';
import { matchesFilter } from '#lib/filter';
import { defaultColumnsFor, fieldGroupBy } from '#lib/organize';
import {
  TODAY,
  defaultView,
  emptyGroups,
  people,
  sampleGroups,
  sampleFields,
  sampleGroupsRich,
  sampleGroupsWithAssignees,
  sampleList,
  samplePriorityGroups,
  sampleTags,
  statuses,
} from '#fixtures/tasks';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ListScreen, type ListScreenProps } from './list-screen';

function Interactive(props: ListScreenProps) {
  const [view, setView] = useState<ListViewOptions>(props.view);
  return (
    <ListScreen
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
  title: 'Screens/List',
  component: ListScreen,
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
    onChangeTask: logAction('onChangeTask'),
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
} satisfies Meta<typeof ListScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Empty: Story = { args: { groups: emptyGroups, list: { ...sampleList, openCount: 0 } } };

export const NoResults: Story = {
  name: 'No results in filters',
  args: { groups: emptyGroups, view: { ...defaultView, priorities: ['urgent'], query: 'pgvector' } },
};

export const Loading: Story = { args: { state: 'loading', groups: [] } };

export const Invalid: Story = { args: { state: 'error', groups: [] } };

export const NotFound: Story = { name: 'Not found', args: { state: 'not-found', list: null, groups: [] } };

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };

export const GroupedByPriority: Story = {
  name: 'Grouped by priority',
  args: { view: { ...defaultView, groupBy: 'priority' }, priorityGroups: samplePriorityGroups },
};

function FocusFirstHandle(props: ListScreenProps) {
  useEffect(() => {
    document.querySelector<HTMLElement>('[data-slot="drag-handle"]')?.focus();
  }, []);
  return <Interactive {...props} />;
}

export const ManualReorder: Story = {
  name: 'Manual reordering',
  args: { onReorderTask: logAction('onReorderTask') },
  render: (args) => <FocusFirstHandle {...args} />,
};

export const WithAssignee: Story = {
  name: 'With assignee',
  args: { view: { ...defaultView, columns: ['priority', 'due', 'estimate', 'type', 'assignee', 'updated-by'] }, groups: sampleGroupsWithAssignees, assignees: people },
};

export const LoadingMore: Story = {
  name: 'Loading more',
  args: { pagination: { loaded: 10, total: 132, status: 'loading' }, onLoadMore: logAction('onLoadMore') },
};

export const MorePages: Story = {
  name: 'More pages',
  args: { pagination: { loaded: 10, total: 132, status: 'idle' }, onLoadMore: logAction('onLoadMore') },
};

export const LoadMoreFailed: Story = {
  name: 'Error loading more',
  args: { pagination: { loaded: 10, total: 132, status: 'error' }, onLoadMore: logAction('onLoadMore') },
};

export const WithTagsAndFields: Story = {
  name: 'With tags and fields',
  args: {
    groups: sampleGroupsRich,
    tags: sampleTags,
    fields: sampleFields.slice(0, 3),
    view: { ...defaultView, columns: defaultColumnsFor(sampleFields.slice(0, 3)) },
    onToggleFavorite: logAction('onToggleFavorite'),
  },
};

export const FilteredByTag: Story = {
  name: 'Filtered by tag',
  args: {
    groups: sampleGroupsRich.map((group) => ({
      ...group,
      tasks: group.tasks.filter((item) => item.tags.some((tag) => tag.id === 'tag-backend')),
    })),
    tags: sampleTags,
    fields: sampleFields.slice(0, 3),
    view: { ...defaultView, tagIds: ['tag-backend'], columns: defaultColumnsFor(sampleFields.slice(0, 3)) },
  },
};

const richArgs = {
  groups: sampleGroupsRich,
  tags: sampleTags,
  fields: organizeFields,
  assignees: people,
  onToggleFavorite: logAction('onToggleFavorite'),
} as const;

const viewControls = {
  views: [originBoardView, originListView, savedListView, savedBoardView],
  activeId: 'list',
  dirty: false,
  onSave: logAction('onSave'),
  onDiscard: logAction('onDiscard'),
  onSaveAsNew: logAction('onSaveAsNew'),
  onCreate: logAction('onCreate'),
  onRename: logAction('onRename'),
  onDuplicate: logAction('onDuplicate'),
  onDelete: logAction('onDelete'),
};

const bulkArgs = {
  onBulkChange: logAction('onBulkChange'),
  onBulkMove: logAction('onBulkMove'),
  onBulkArchive: logAction('onBulkArchive'),
} as const;

export const WithViews: Story = {
  name: 'With saved views',
  args: { ...richArgs, view: { ...defaultView, columns: columnsWithFields }, views: viewControls },
};

export const ViewWithChanges: Story = {
  name: 'View with unsaved changes',
  args: {
    ...richArgs,
    view: { ...defaultView, columns: columnsWithFields, sort: 'due', priorities: ['urgent', 'high'] },
    views: { ...viewControls, dirty: true },
  },
};

export const SavedView: Story = {
  name: 'Saved view open',
  args: {
    ...richArgs,
    groups: [],
    buckets: bucketsByArea,
    view: savedListView.options,
    views: { ...viewControls, activeId: savedListView.id },
  },
};

export const GroupedByField: Story = {
  name: 'Grouped by field',
  args: {
    ...richArgs,
    buckets: bucketsByArea,
    view: { ...defaultView, groupBy: fieldGroupBy('field-area'), columns: columnsWithFields },
  },
};

export const GroupedByType: Story = {
  name: 'Grouped by type',
  args: { ...richArgs, buckets: bucketsByType, view: { ...defaultView, groupBy: 'type', columns: columnsWithFields } },
};

export const GroupedByAssignee: Story = {
  name: 'Grouped by assignee',
  args: {
    ...richArgs,
    buckets: bucketsByAssignee,
    view: { ...defaultView, groupBy: 'assignee', columns: ['priority', 'due', 'estimate', 'type', 'updated-by'] },
  },
};

export const GroupedByTag: Story = {
  name: 'Grouped by tag',
  args: { ...richArgs, buckets: bucketsByTag, view: { ...defaultView, groupBy: 'tag', columns: columnsWithFields } },
};

export const ConfiguredColumns: Story = {
  name: 'Configured columns',
  args: {
    ...richArgs,
    view: { ...defaultView, columns: ['field:field-area', 'priority', 'assignee', 'field:field-effort', 'due'] },
  },
};

export const BatchSelection: Story = {
  name: 'Bulk selection',
  args: {
    ...richArgs,
    ...bulkArgs,
    view: { ...defaultView, columns: columnsWithFields },
    defaultSelectedIds: ['t-104', 't-107', 't-106'],
  },
};

export const BatchStatusMenu: Story = {
  name: 'Batch with the Status menu',
  args: {
    ...richArgs,
    ...bulkArgs,
    view: { ...defaultView, columns: columnsWithFields },
    defaultSelectedIds: ['t-104', 't-107', 't-106'],
    defaultBulkMenu: 'status',
  },
};

export const SelectionOnMobile: Story = {
  name: 'Bulk selection on mobile',
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  args: { ...richArgs, ...bulkArgs, defaultSelectedIds: ['t-104', 't-107'] },
};

function filtered(groups: TaskGroup[], filter: FilterGroup | null): TaskGroup[] {
  if (filter === null) return groups;
  return groups.map((group) => ({
    ...group,
    tasks: group.tasks.filter((task) => matchesFilter(filter, task, TODAY, sampleFields)),
  }));
}

const advancedBase = {
  groups: sampleGroupsWithAssignees,
  assignees: people,
  fields: sampleFields,
  tags: sampleTags,
  view: { ...defaultView, columns: ['priority', 'due', 'estimate', 'type', 'assignee', 'updated-by'] },
} satisfies Partial<ListScreenProps>;

function aiOf(run: FilterAi['run']): FilterAi {
  return { run, phrase: aiFilterPhrase, onGenerate: logAction('onGenerate'), onDiscard: logAction('onDiscard') };
}

function advancedOptions(patch: Partial<NonNullable<ListScreenProps['advancedFilter']>> = {}): NonNullable<ListScreenProps['advancedFilter']> {
  return { today: TODAY, statuses, assignees: people, ai: aiOf({ status: 'idle' }), ...patch };
}

export const AdvancedFilter: Story = {
  name: 'Advanced filter',
  args: {
    ...advancedBase,
    groups: filtered(sampleGroupsWithAssignees, sampleAdvancedFilter),
    view: { ...advancedBase.view, filter: sampleAdvancedFilter },
    advancedFilter: advancedOptions({ defaultDraft: { filter: sampleAdvancedFilter, phrase: null } }),
  },
};

export const AdvancedFilterApplied: Story = {
  name: 'Advanced filter applied',
  args: {
    ...advancedBase,
    groups: filtered(sampleGroupsWithAssignees, sampleAdvancedFilter),
    view: { ...advancedBase.view, filter: sampleAdvancedFilter },
    advancedFilter: advancedOptions(),
  },
};

export const FilterCreatedByPhrase: Story = {
  name: 'Filter created from a phrase',
  args: {
    ...advancedBase,
    advancedFilter: advancedOptions({ defaultDraft: { filter: sampleAiFilter, phrase: aiFilterPhrase } }),
  },
};

export const FilterByPhraseGenerating: Story = {
  name: 'Filter by phrase: generating',
  args: { ...advancedBase, advancedFilter: advancedOptions({ defaultAiOpen: true, ai: aiOf({ status: 'generating' }) }) },
};

export const FilterByPhrasePreview: Story = {
  name: 'Filter by phrase: preview',
  args: {
    ...advancedBase,
    advancedFilter: advancedOptions({
      defaultAiOpen: true,
      ai: aiOf({ status: 'ready', result: sampleAiFilter, basis: ["this list's fields", 'the people and agents'] }),
    }),
  },
};

export const FilterByPhraseFailed: Story = {
  name: 'Filter by phrase: error',
  args: {
    ...advancedBase,
    advancedFilter: advancedOptions({
      defaultAiOpen: true,
      ai: aiOf({ status: 'error', message: "Brain didn't respond. The filter wasn't created and nothing was changed. Try again." }),
    }),
  },
};

export const AdvancedFilterOnMobile: Story = {
  name: 'Advanced filter on mobile',
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  args: {
    ...advancedBase,
    groups: filtered(sampleGroupsWithAssignees, sampleAdvancedFilter),
    view: { ...advancedBase.view, filter: sampleAdvancedFilter },
    advancedFilter: advancedOptions({ defaultDraft: { filter: sampleAdvancedFilter, phrase: null } }),
  },
};

export const WithBlocks: Story = {
  name: 'With blocked tasks',
  args: {
    groups: sampleGroups.map((group, groupIndex) => ({
      ...group,
      tasks: group.tasks.map((task, index) =>
        groupIndex === 0 && index === 1
          ? { ...task, blockedBy: 2 }
          : groupIndex === 1 && index === 0
            ? { ...task, blocking: 3 }
            : task,
      ),
    })),
  },
};

function ListWithStatusEditor(props: ListScreenProps) {
  const statusEditor = useStatusEditorDemo(backendStatusItems);
  const groups = coloredGroups(statusEditor.statuses);
  return <Interactive {...props} groups={groups} statuses={statusEditor.statuses.map(toStatus)} statusEditor={statusEditor} />;
}

export const WithStatusEditor: Story = {
  name: 'With status editor',
  render: (args) => <ListWithStatusEditor {...args} />,
};

export const StatusWithColor: Story = {
  name: 'Status with color',
  args: { groups: coloredGroups(backendStatusItems), statuses: backendStatusItems.map(toStatus) },
};

export const WithDelete: Story = { name: 'With Delete', args: { onDeleteTask: logAction('onDeleteTask') } };
