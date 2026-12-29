import { m } from '@physalis/i18n';
import { CircleDashedIcon, ListIcon, SearchIcon } from 'lucide-react';

import { Button } from '#components/button';
import { Combobox } from '#components/combobox';
import { DatePicker } from '#components/date-picker';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '#components/dropdown-menu';
import { Input } from '#components/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/select';
import { DocSearchRow } from '#domain/doc-search-row';
import { EmptyState } from '#domain/empty-state';
import { HighlightedText } from '#domain/highlighted-text';
import { SearchLayerMark } from '#domain/search-layer-mark';
import { TaskRow, TaskRowHeader, TaskRowSkeleton } from '#domain/task-row';
import { StatusGlyph } from '#domain/status-badge';
import {
  NO_SEARCH_FILTERS,
  STATUS_GROUP_LABEL,
  STATUS_GROUPS,
  type ListColumnId,
  type ListOption,
  type ScreenState,
  type SearchFilters,
  type SearchItem,
  type SearchKindFilter,
  type SearchPeriod,
  type TaskPatch,
  type TaskSummary,
} from '#lib/domain';
import {
  DOCS_WITHOUT_STATUS_EMPTY,
  DOCS_WITHOUT_STATUS_NOTE,
  SEARCH_DEGRADED_BODY,
  SEARCH_DEGRADED_EMPTY,
  SEARCH_DEGRADED_TITLE,
  SEARCH_KIND_ARIA,
  SEARCH_KIND_FILTERS,
  SEARCH_KIND_LABEL,
  SEARCH_KIND_PREFIX,
  docsOnlyWithStatus,
  isSemanticOnly,
  searchItemKey,
  statusFilterDropsDocs,
} from '#lib/search';
import { Callout } from '#patterns/callout';
import { Page } from '#patterns/page';
import { PageHeader } from '#patterns/page-header';
import { Toolbar } from '#patterns/toolbar';

const DEFAULT_EXAMPLES = [m.search.exampleReview, m.search.exampleQuota, m.search.exampleRef, m.search.exampleObsidian];

export interface SearchScreenProps {
  /** Field text, controlled by whoever uses the screen. */
  query: string;
  onQueryChange: (query: string) => void;
  /** Status of the results for the current text; ignored when the field is empty. */
  state: ScreenState;
  /** Tasks and docs in relevance order, as the search returned them: a single list, with no groups. */
  results: SearchItem[];
  /** The search by meaning is down: the results come only from the words. It does not block anything. */
  degraded: boolean;
  today: string;
  openTaskRef?: string | null;
  onOpenTask: (ref: string) => void;
  onChangeTask: (task: TaskSummary, patch: TaskPatch) => void;
  onRetry?: () => void;
  /** Suggestions shown with the field empty. */
  examples?: string[];
  /** Filters by type, list, status and period; without onFiltersChange, the filter bar does not appear. */
  filters?: SearchFilters;
  onFiltersChange?: (filters: SearchFilters) => void;
  /** Lists that can be chosen in the filter. */
  lists?: ListOption[];
  /** Row columns, in order; without this prop, the usual ones (priority, due date, estimate, type and who changed it). */
  columns?: ListColumnId[];
  /** There are more results beyond the ones shown (the search is paginated on the server): "Load more" appears. */
  hasMore?: boolean;
  /** Next page in progress. */
  loadingMore?: boolean;
  /** The next page did not load; the ones already here remain valid. */
  loadMoreError?: boolean;
  onLoadMore?: () => void;
}

const PERIODS: { kind: SearchPeriod['kind']; label: string }[] = [
  { kind: 'any', label: m.search.periodAny },
  { kind: 'today', label: m.search.periodToday },
  { kind: 'last-7-days', label: m.search.periodLast7Days },
  { kind: 'last-30-days', label: m.search.periodLast30Days },
  { kind: 'custom', label: m.search.periodCustom },
];

function periodOf(kind: string): SearchPeriod | null {
  switch (kind) {
    case 'any':
    case 'today':
    case 'last-7-days':
    case 'last-30-days':
      return { kind };
    case 'custom':
      return { kind: 'custom', from: null, to: null };
    default:
      return null;
  }
}

function kindOf(value: string): SearchKindFilter | null {
  return SEARCH_KIND_FILTERS.find((kind) => kind === value) ?? null;
}

export function hasSearchFilters(filters: SearchFilters): boolean {
  return (
    filters.kind !== 'all' || filters.listIds.length > 0 || filters.statusGroups.length > 0 || filters.period.kind !== 'any'
  );
}

function SearchFilterBar({
  filters,
  lists,
  today,
  onChange,
}: {
  filters: SearchFilters;
  lists: ListOption[];
  today: string;
  onChange: (filters: SearchFilters) => void;
}) {
  const period = filters.period;
  const chosen = lists.filter((list) => filters.listIds.includes(list.id)).map((list) => list.name);
  const listText =
    chosen.length === 0 ? m.search.listsAll : chosen.length <= 2 ? chosen.join(', ') : m.search.listsMore({ first: chosen[0] ?? '', count: chosen.length - 1 });
  const statusText =
    filters.statusGroups.length === 0
      ? m.search.statusAll
      : filters.statusGroups.map((group) => STATUS_GROUP_LABEL[group]).join(', ');

  return (
    <Toolbar role="group" aria-label={m.search.filtersLabel}>
      <Select
        value={filters.kind}
        onValueChange={(value) => {
          const kind = kindOf(value);
          if (kind) onChange({ ...filters, kind });
        }}
      >
        <SelectTrigger size="sm" aria-label={SEARCH_KIND_ARIA} className="min-w-44">
          <span className="text-muted-foreground">{SEARCH_KIND_PREFIX}</span>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {SEARCH_KIND_FILTERS.map((kind) => (
            <SelectItem key={kind} value={kind}>
              {SEARCH_KIND_LABEL[kind]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Combobox
        multiple
        label={m.search.listsLabel}
        searchPlaceholder={m.search.listsSearchPlaceholder}
        options={lists.map((list) => ({
          value: list.id,
          label: list.name,
          description: list.location,
          icon: <ListIcon className="size-4 text-muted-foreground" />,
        }))}
        value={filters.listIds}
        onChange={(listIds) => {
          onChange({ ...filters, listIds });
        }}
      >
        <Button variant={filters.listIds.length > 0 ? 'secondary' : 'outline'} size="sm" className="max-w-64">
          <ListIcon />
          <span className="text-muted-foreground">{m.search.listsPrefix}</span>
          <span className="truncate">{listText}</span>
        </Button>
      </Combobox>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button variant={filters.statusGroups.length > 0 ? 'secondary' : 'outline'} size="sm">
            <CircleDashedIcon />
            <span className="text-muted-foreground">{m.search.statusPrefix}</span>
            {statusText}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-52">
          <DropdownMenuLabel>{m.search.statusGroupLabel}</DropdownMenuLabel>
          {STATUS_GROUPS.map((group) => (
            <DropdownMenuCheckboxItem
              key={group}
              checked={filters.statusGroups.includes(group)}
              onSelect={(event) => {
                event.preventDefault();
              }}
              onCheckedChange={(checked) => {
                onChange({
                  ...filters,
                  statusGroups: checked
                    ? [...filters.statusGroups, group]
                    : filters.statusGroups.filter((item) => item !== group),
                });
              }}
            >
              <StatusGlyph group={group} />
              {STATUS_GROUP_LABEL[group]}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Select
        value={period.kind}
        onValueChange={(kind) => {
          const next = periodOf(kind);
          if (next) onChange({ ...filters, period: next });
        }}
      >
        <SelectTrigger size="sm" aria-label={m.search.changedAria} className="min-w-44">
          <span className="text-muted-foreground">{m.search.changedPrefix}</span>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {PERIODS.map((option) => (
            <SelectItem key={option.kind} value={option.kind}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {period.kind === 'custom' ? (
        <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <DatePicker
            label={m.search.dateFromLabel}
            placeholder={m.search.dateFromPlaceholder}
            className="h-7 w-32"
            value={period.from}
            today={today}
            onChange={(from) => {
              onChange({ ...filters, period: { ...period, from } });
            }}
          />
          {m.search.dateConnector}
          <DatePicker
            label={m.search.dateUntilLabel}
            placeholder={m.search.dateUntilPlaceholder}
            className="h-7 w-32"
            value={period.to}
            today={today}
            onChange={(to) => {
              onChange({ ...filters, period: { ...period, to } });
            }}
          />
        </span>
      ) : null}
      {hasSearchFilters(filters) ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            onChange(NO_SEARCH_FILTERS);
          }}
        >
          {m.search.clearFilters}
        </Button>
      ) : null}
    </Toolbar>
  );
}

export function SearchScreen({
  query,
  onQueryChange,
  state,
  results,
  degraded,
  today,
  openTaskRef = null,
  onOpenTask,
  onChangeTask,
  onRetry,
  examples = DEFAULT_EXAMPLES,
  filters = NO_SEARCH_FILTERS,
  onFiltersChange,
  lists = [],
  columns,
  hasMore = false,
  loadingMore = false,
  loadMoreError = false,
  onLoadMore,
}: SearchScreenProps) {
  const term = query.trim();
  const filtered = hasSearchFilters(filters);
  const hasTask = results.some((result) => result.kind === 'task');

  return (
    <Page
      busy={term !== '' && state === 'loading'}
      header={
        <PageHeader title={m.search.title}>
          <div className="relative max-w-2xl">
            <SearchIcon aria-hidden className="pointer-events-none absolute top-2.5 left-3 size-5 text-muted-foreground" />
            <Input
              autoFocus
              type="search"
              aria-label={m.search.fieldLabel}
              placeholder={m.search.fieldPlaceholder}
              className="h-10 pl-10 text-base"
              value={query}
              onChange={(event) => {
                onQueryChange(event.target.value);
              }}
            />
          </div>
          {onFiltersChange ? (
            <SearchFilterBar filters={filters} lists={lists} today={today} onChange={onFiltersChange} />
          ) : null}
          {onFiltersChange && statusFilterDropsDocs(filters) ? (
            <p className="text-xs text-muted-foreground">{DOCS_WITHOUT_STATUS_NOTE}</p>
          ) : null}
        </PageHeader>
      }
    >
      <div className="flex flex-col gap-3">
        {degraded && term !== '' && state === 'ready' ? (
          <Callout tone="warning" title={SEARCH_DEGRADED_TITLE} className="max-w-2xl">
            {SEARCH_DEGRADED_BODY}
          </Callout>
        ) : null}

        {term === '' ? (
          <EmptyState
            kind="empty"
            title={m.search.emptyTitle}
            description={m.search.emptyDescription}
            action={examples.map((example) => (
              <Button
                key={example}
                variant="outline"
                size="sm"
                onClick={() => {
                  onQueryChange(example);
                }}
              >
                {example}
              </Button>
            ))}
          />
        ) : null}

        {term !== '' && state === 'loading' ? (
          <div className="border-t border-border">
            {Array.from({ length: 5 }, (_, index) => (
              <TaskRowSkeleton key={index} />
            ))}
            <span className="sr-only">{m.search.searching}</span>
          </div>
        ) : null}

        {term !== '' && state === 'error' ? (
          <EmptyState
            kind="error"
            title={m.search.errorTitle}
            description={m.search.errorDescription}
            action={
              onRetry ? (
                <Button variant="outline" onClick={onRetry}>
                  {m.common.tryAgain}
                </Button>
              ) : null
            }
          />
        ) : null}

        {term !== '' && state === 'ready' && results.length === 0 ? (
          <EmptyState
            kind="no-results"
            title={m.search.noResultsTitle({ term })}
            description={
              docsOnlyWithStatus(filters)
                ? DOCS_WITHOUT_STATUS_EMPTY
                : degraded
                  ? SEARCH_DEGRADED_EMPTY
                  : filtered
                    ? m.search.noResultsFiltered
                    : m.search.noResultsDefault
            }
            action={
              filtered && onFiltersChange ? (
                <Button
                  variant="outline"
                  onClick={() => {
                    onFiltersChange(NO_SEARCH_FILTERS);
                  }}
                >
                  {m.search.clearFilters}
                </Button>
              ) : null
            }
          />
        ) : null}

        {term !== '' && state === 'ready' && results.length > 0 ? (
          <section aria-label={m.search.resultsSection}>
            <p className="pb-2 text-sm text-muted-foreground" aria-live="polite">
              {m.search.resultsFor({ count: results.length, showing: hasMore })}{' '}
              <span className="font-semibold text-foreground">{term}</span>
            </p>
            <div className="border-t border-border">
              {hasTask ? <TaskRowHeader {...(columns ? { columns } : {})} /> : null}
              {results.map((result) =>
                result.kind === 'doc' ? (
                  <DocSearchRow key={searchItemKey(result)} result={result} />
                ) : (
                  <TaskRow
                    key={searchItemKey(result)}
                    task={result.task}
                    statuses={result.statuses}
                    {...(columns ? { columns } : {})}
                    today={today}
                    location={result.location}
                    selected={openTaskRef === result.task.ref}
                    onOpen={onOpenTask}
                    onChange={(patch) => {
                      onChangeTask(result.task, patch);
                    }}
                  >
                    {result.snippet ? (
                      <p className="line-clamp-2 pt-0.5 pl-0.5 text-sm text-muted-foreground">
                        <HighlightedText parts={result.snippet} />
                      </p>
                    ) : null}
                    {isSemanticOnly(result.matched) ? <SearchLayerMark className="pt-0.5 pl-0.5" /> : null}
                  </TaskRow>
                ),
              )}
            </div>
            {hasMore || loadMoreError ? (
              <div className="flex flex-col gap-3 pt-3">
                {loadMoreError ? (
                  <Callout
                    tone="error"
                    title={m.search.loadMoreErrorTitle}
                    actions={
                      onLoadMore ? (
                        <Button size="sm" variant="outline" onClick={onLoadMore}>
                          {m.common.tryAgain}
                        </Button>
                      ) : null
                    }
                  >
                    {m.search.loadMoreErrorDescription}
                  </Callout>
                ) : (
                  <div>
                    <Button variant="outline" size="sm" loading={loadingMore} onClick={onLoadMore} disabled={!onLoadMore}>
                      {loadingMore ? m.common.loading : m.search.loadMoreResults}
                    </Button>
                  </div>
                )}
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
    </Page>
  );
}
