import { m } from '@physalis/i18n';
import { EllipsisIcon, LayersIcon, ListFilterIcon, PlusIcon, SearchIcon, XIcon } from 'lucide-react';
import { useId, useState } from 'react';

import { Button } from '#components/button';
import { Checkbox } from '#components/checkbox';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '#components/dropdown-menu';
import { Input } from '#components/input';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover';
import { RadioGroup, RadioGroupItem } from '#components/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/select';
import { Skeleton } from '#components/skeleton';
import { CardFieldsSettings } from '#domain/card-fields-settings';
import { ColumnSettings } from '#domain/column-settings';
import { FavoriteToggle } from '#domain/favorite-toggle';
import { PriorityGlyph } from '#domain/priority-badge';
import { StatusEditorDialog } from '#domain/status-editor-dialog';
import { TagChip } from '#domain/tag-chip';
import { TaskTypeIcon } from '#domain/task-fields';
import { UnsavedViewBar, ViewTabs } from '#domain/view-tabs';
import {
  CLEARED_FILTERS,
  PRIORITIES,
  PRIORITY_LABEL,
  SORT_MODE_LABEL,
  SORT_MODES,
  TASK_TYPE_LABEL,
  TASK_TYPES,
  isFilteredView,
  type CustomFieldDef,
  type ListGroupBy,
  type ListSummary,
  type ListViewOptions,
  type NewTaskInput,
  type SavedView,
  type Tag,
  type ViewControls,
} from '#lib/domain';
import { changedSettings, dragRule, groupByLabel, groupByOptions, isNativeGroupBy } from '#lib/organize';
import type { StatusEditorOptions } from '#lib/statuses';
import { FormField } from '#patterns/form-field';
import { PageHeader } from '#patterns/page-header';
import { Toolbar, ToolbarNote, ToolbarSpacer } from '#patterns/toolbar';

import {
  AdvancedFilterBar,
  AdvancedFilterButtons,
  AdvancedFilterDialog,
  useAdvancedFilter,
  type AdvancedFilterOptions,
} from './advanced-filter';

function toggle<T>(values: readonly T[], value: T): T[] {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
}

function FilterPopover({
  view,
  tags,
  onViewChange,
}: {
  view: ListViewOptions;
  tags: Tag[];
  onViewChange: (patch: Partial<ListViewOptions>) => void;
}) {
  const count = view.priorities.length + view.types.length + view.tagIds.length + (view.showClosed ? 0 : 1);
  const closedId = useId();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant={count > 0 ? 'secondary' : 'outline'} size="sm">
          <ListFilterIcon />
          {m.lists.filter}
          {count > 0 ? <span className="text-primary tabular-nums">{count}</span> : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80">
        <div className="grid grid-cols-2 gap-x-4 gap-y-1">
          <fieldset className="flex flex-col gap-1.5">
            <legend className="pb-1.5 text-xs font-semibold text-muted-foreground">{m.lists.priority}</legend>
            {PRIORITIES.map((priority) => (
              <label key={priority} className="flex cursor-pointer items-center gap-2 text-sm">
                <Checkbox
                  checked={view.priorities.includes(priority)}
                  onCheckedChange={() => {
                    onViewChange({ priorities: toggle(view.priorities, priority) });
                  }}
                />
                <PriorityGlyph priority={priority} />
                {PRIORITY_LABEL[priority]}
              </label>
            ))}
          </fieldset>
          <fieldset className="flex flex-col gap-1.5">
            <legend className="pb-1.5 text-xs font-semibold text-muted-foreground">{m.lists.type}</legend>
            {TASK_TYPES.map((type) => (
              <label key={type} className="flex cursor-pointer items-center gap-2 text-sm">
                <Checkbox
                  checked={view.types.includes(type)}
                  onCheckedChange={() => {
                    onViewChange({ types: toggle(view.types, type) });
                  }}
                />
                <TaskTypeIcon type={type} />
                {TASK_TYPE_LABEL[type]}
              </label>
            ))}
          </fieldset>
        </div>
        {tags.length > 0 ? (
          <fieldset className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 border-t border-border pt-3">
            <legend className="pb-1.5 text-xs font-semibold text-muted-foreground">{m.lists.tagsAny}</legend>
            {tags.map((tag) => (
              <label key={tag.id} className="flex min-w-0 cursor-pointer items-center gap-2 text-sm">
                <Checkbox
                  checked={view.tagIds.includes(tag.id)}
                  onCheckedChange={() => {
                    onViewChange({ tagIds: toggle(view.tagIds, tag.id) });
                  }}
                />
                <TagChip tag={tag} />
              </label>
            ))}
          </fieldset>
        ) : null}
        <div className="mt-3 flex items-center justify-between border-t border-border pt-3">
          <label htmlFor={closedId} className="flex cursor-pointer items-center gap-2 text-sm">
            <Checkbox
              id={closedId}
              checked={view.showClosed}
              onCheckedChange={(checked) => {
                onViewChange({ showClosed: checked === true });
              }}
            />
            {m.lists.showClosed}
          </label>
          {isFilteredView(view) ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                onViewChange(CLEARED_FILTERS);
              }}
            >
              {m.lists.clearFilters}
            </Button>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function GroupPopover({
  current,
  view,
  fields,
  onViewChange,
}: {
  current: 'list' | 'board';
  view: ListViewOptions;
  fields: CustomFieldDef[];
  onViewChange: (patch: Partial<ListViewOptions>) => void;
}) {
  const options = groupByOptions(fields);
  const native = options.filter((option) => !option.custom);
  const custom = options.filter((option) => option.custom);
  const renderOption = (option: { value: ListGroupBy; label: string }) => (
    <label key={option.value} className="flex cursor-pointer items-center gap-2 text-sm">
      <RadioGroupItem value={option.value} />
      {option.label}
    </label>
  );
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm">
          <LayersIcon />
          <span className="text-muted-foreground">{m.lists.groupLabel}</span>
          {groupByLabel(view.groupBy, fields)}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72">
        <fieldset className="flex flex-col gap-2">
          <legend className="pb-1.5 text-xs font-semibold text-muted-foreground">{m.lists.groupBy}</legend>
          <RadioGroup
            value={view.groupBy}
            onValueChange={(value) => {
              const groupBy = options.find((option) => option.value === value)?.value;
              if (groupBy) onViewChange({ groupBy });
            }}
          >
            {native.map(renderOption)}
            {custom.length > 0 ? (
              <>
                <p className="mt-1 border-t border-border pt-2 text-xs font-semibold text-muted-foreground">{m.lists.customFields}</p>
                {custom.map(renderOption)}
              </>
            ) : null}
          </RadioGroup>
        </fieldset>
        <p className="mt-3 border-t border-border pt-3 text-xs text-muted-foreground">
          <span className="font-semibold text-foreground">{m.lists.whenDragging}</span>
          {dragRule(view.groupBy, current, fields)}
        </p>
      </PopoverContent>
    </Popover>
  );
}

function SortSelect({
  view,
  onViewChange,
}: {
  view: ListViewOptions;
  onViewChange: (patch: Partial<ListViewOptions>) => void;
}) {
  return (
    <Select
      value={view.sort}
      onValueChange={(value) => {
        const sort = SORT_MODES.find((mode) => mode === value);
        if (sort) onViewChange({ sort });
      }}
    >
      <SelectTrigger size="sm" aria-label={m.lists.sortBy} className="min-w-36">
        <span className="text-muted-foreground">{m.lists.sortLabel}</span>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {SORT_MODES.map((mode) => (
          <SelectItem key={mode} value={mode}>
            {SORT_MODE_LABEL[mode]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function QueryInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="relative">
      <SearchIcon aria-hidden className="pointer-events-none absolute top-1.5 left-2 size-4 text-muted-foreground" />
      <Input
        aria-label={m.lists.filterThisList}
        placeholder={m.lists.filterThisList}
        className="h-7 w-48 pr-7 pl-7"
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      {value !== '' ? (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={m.lists.clearTextFilter}
          className="absolute top-0.5 right-0.5 text-muted-foreground"
          onClick={() => {
            onChange('');
          }}
        >
          <XIcon />
        </Button>
      ) : null}
    </div>
  );
}

function NewTaskPopover({ onCreateTask }: { onCreateTask: (input: NewTaskInput) => void }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm">
          <PlusIcon />
          {m.lists.newTask}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80">
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            const value = title.trim();
            if (value === '') return;
            onCreateTask({ title: value, open: true });
            setTitle('');
            setOpen(false);
          }}
        >
          <FormField label={m.lists.taskTitle} help={m.lists.taskTitleHelp}>
            <Input
              autoFocus
              placeholder={m.lists.whatNeedsDoing}
              value={title}
              onChange={(event) => {
                setTitle(event.target.value);
              }}
            />
          </FormField>
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={title.trim() === ''}>
              {m.lists.createAndOpen}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

export interface ListHeaderProps {
  current: 'list' | 'board';
  list: ListSummary | null;
  view: ListViewOptions;
  onViewChange: (patch: Partial<ListViewOptions>) => void;
  onCreateTask: (input: NewTaskInput) => void;
  tags?: Tag[];
  fields?: CustomFieldDef[];
  onToggleFavorite?: (favorite: boolean) => void;
  views?: ViewControls;
  advancedFilter?: AdvancedFilterOptions;
  statusEditor?: StatusEditorOptions;
}

function ListMenu({ onEditStatuses }: { onEditStatuses: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={m.lists.moreListActions} className="text-muted-foreground">
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem onSelect={onEditStatuses}>{m.lists.editStatuses}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function originViews(view: ListViewOptions): SavedView[] {
  return [
    { id: 'board', name: m.lists.boardKind, kind: 'board', builtIn: true, options: view },
    { id: 'list', name: m.lists.listKind, kind: 'list', builtIn: true, options: view },
  ];
}

function dragTarget(groupBy: ListGroupBy): 'status' | 'priority' | 'type' | 'assignee' | 'tag' | 'field' {
  return isNativeGroupBy(groupBy) ? groupBy : 'field';
}

export function ListHeader({
  current,
  list,
  view,
  onViewChange,
  onCreateTask,
  tags = [],
  fields = [],
  onToggleFavorite,
  views,
  advancedFilter,
  statusEditor,
}: ListHeaderProps) {
  const controller = useAdvancedFilter(advancedFilter, view, fields);
  const [statusesOpen, setStatusesOpen] = useState(false);
  if (!list) {
    return (
      <div aria-hidden className="flex flex-col gap-3 px-4 pt-5 pb-3 sm:px-6">
        <Skeleton className="h-3 w-40" />
        <Skeleton className="h-8 w-64" />
        <Skeleton className="mt-2 h-7 w-full max-w-xl" />
      </div>
    );
  }

  const tabViews = views?.views ?? originViews(view);
  const activeId = views?.activeId ?? (current === 'list' ? 'list' : 'board');
  const activeView = tabViews.find((item) => item.id === activeId);
  const dirty = views?.dirty ?? false;
  const noteSort = view.sort !== 'manual';
  const target = dragTarget(view.groupBy);
  const sortName = SORT_MODE_LABEL[view.sort].toLowerCase();

  return (
    <PageHeader
      sticky
      breadcrumb={list.path.slice(0, -1).map((segment) => ({ label: segment.name }))}
      title={list.name}
      meta={m.lists.openTasks({ count: list.openCount })}
      actions={
        onToggleFavorite || statusEditor ? (
          <>
            {onToggleFavorite ? (
              <FavoriteToggle favorite={list.favorite} subject={m.lists.listSubject({ name: list.name })} onChange={onToggleFavorite} />
            ) : null}
            {statusEditor ? (
              <ListMenu
                onEditStatuses={() => {
                  setStatusesOpen(true);
                }}
              />
            ) : null}
          </>
        ) : null
      }
    >
      <ViewTabs
        views={tabViews}
        activeId={activeId}
        listId={list.id}
        dirty={dirty}
        fields={fields}
        tags={tags}
        {...(views
          ? { onCreate: views.onCreate, onRename: views.onRename, onDuplicate: views.onDuplicate, onDelete: views.onDelete }
          : {})}
      />
      <Toolbar>
        <FilterPopover view={view} tags={tags} onViewChange={onViewChange} />
        {advancedFilter ? (
          <AdvancedFilterButtons options={advancedFilter} view={view} tags={tags} fields={fields} controller={controller} />
        ) : null}
        <SortSelect view={view} onViewChange={onViewChange} />
        <GroupPopover current={current} view={view} fields={fields} onViewChange={onViewChange} />
        {current === 'list' ? (
          <ColumnSettings
            columns={view.columns}
            fields={fields}
            onChange={(columns) => {
              onViewChange({ columns });
            }}
          />
        ) : null}
        {current === 'board' && fields.length > 0 ? (
          <CardFieldsSettings
            value={view.cardFieldIds}
            fields={fields}
            onChange={(cardFieldIds) => {
              onViewChange({ cardFieldIds });
            }}
          />
        ) : null}
        <QueryInput
          value={view.query}
          onChange={(query) => {
            onViewChange({ query });
          }}
        />
        {view.groupBy !== 'status' ? (
          <ToolbarNote>{dragRule(view.groupBy, current, fields)}</ToolbarNote>
        ) : null}
        {view.groupBy === 'status' && current === 'board' && noteSort ? (
          <ToolbarNote>{m.lists.boardSortNote({ sort: sortName, target, field: groupByLabel(view.groupBy, fields) })}</ToolbarNote>
        ) : null}
        {view.groupBy === 'status' && current === 'list' && noteSort ? (
          <ToolbarNote>{m.lists.listSortNote({ sort: sortName })}</ToolbarNote>
        ) : null}
        <ToolbarSpacer />
        <NewTaskPopover onCreateTask={onCreateTask} />
      </Toolbar>
      {advancedFilter ? (
        <>
          <AdvancedFilterBar
            options={advancedFilter}
            view={view}
            tags={tags}
            fields={fields}
            onViewChange={onViewChange}
            controller={controller}
          />
          <AdvancedFilterDialog
            options={advancedFilter}
            view={view}
            tags={tags}
            fields={fields}
            onViewChange={onViewChange}
            controller={controller}
          />
        </>
      ) : null}
      {views && dirty && activeView ? (
        <UnsavedViewBar
          viewName={activeView.name}
          changes={changedSettings(activeView.options, view)}
          onSave={views.onSave}
          onDiscard={views.onDiscard}
          onSaveAsNew={views.onSaveAsNew}
        />
      ) : null}
      {statusEditor ? <StatusEditorDialog open={statusesOpen} onOpenChange={setStatusesOpen} editor={statusEditor} /> : null}
    </PageHeader>
  );
}
