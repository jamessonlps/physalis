import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { m } from '@physalis/i18n';

import { Button } from '#components/button';
import { EmptyState } from '#domain/empty-state';
import { TaskRow, TaskRowHeader, TaskRowSkeleton } from '#domain/task-row';
import { StatusBadge } from '#domain/status-badge';
import type { ScreenState, TaskPatch, TaskSummary, WorkBlock, WorkBlockKey } from '#lib/domain';
import { addDays, formatList, formatWeekRange, weekStartOf } from '#lib/format';
import { collapseAllGroups, expandAllGroups, withCollapsed } from '#lib/my-work';
import { CollapsibleGroup } from '#patterns/collapsible-group';
import { Page } from '#patterns/page';
import { PageHeader } from '#patterns/page-header';
import { Section } from '#patterns/section';

export interface MyWorkScreenProps {
  state: ScreenState;
  /** Today (YYYY-MM-DD): the reference for the overdue marks and for the current week. */
  today: string;
  /** The Sunday (YYYY-MM-DD) that starts the week shown. */
  weekStart: string;
  /** The Saturday (YYYY-MM-DD) that ends the week shown. */
  weekEnd: string;
  /** Open tasks due before the week (or before today, in a future week), by Space › List › Status. */
  overdue: WorkBlock;
  /** Open tasks due in the week. */
  week: WorkBlock;
  /** Closed tasks due in the week. */
  done: WorkBlock;
  /** Keys of what is collapsed: the blocks (`overdue`, `week`, `done`) and the spaces, lists and statuses by their `key`. */
  collapsed: ReadonlySet<string>;
  /** The collapsed set after a person opened, collapsed, or used "Expand all" or "Collapse all". The screen never reads storage. */
  onCollapsedChange: (collapsed: ReadonlySet<string>) => void;
  /** Goes to another week: previous, next, or back to the current one; receives the Sunday of the week. */
  onWeekChange: (weekStart: string) => void;
  /** Ref of the task open in the panel, to highlight the row. */
  openTaskRef?: string | null;
  onOpenTask: (ref: string) => void;
  onChangeTask: (task: TaskSummary, patch: TaskPatch) => void;
  onRetry?: () => void;
}

interface TreeProps {
  today: string;
  collapsed: ReadonlySet<string>;
  onCollapsedChange: (collapsed: ReadonlySet<string>) => void;
  openTaskRef: string | null;
  onOpenTask: (ref: string) => void;
  onChangeTask: (task: TaskSummary, patch: TaskPatch) => void;
}

function BlockTree({
  block,
  today,
  collapsed,
  onCollapsedChange,
  openTaskRef,
  onOpenTask,
  onChangeTask,
}: TreeProps & { block: WorkBlock }) {
  const setOpen = (key: string, open: boolean) => {
    onCollapsedChange(withCollapsed(collapsed, key, !open));
  };
  return (
    <div className="flex flex-col gap-1">
      {block.spaces.some((space) => !collapsed.has(space.key)) ? <TaskRowHeader /> : null}
      {block.spaces.map((space) => (
        <CollapsibleGroup
          key={space.key}
          title={space.name}
          count={space.count}
          heading={3}
          open={!collapsed.has(space.key)}
          onOpenChange={(open) => {
            setOpen(space.key, open);
          }}
        >
          {space.lists.map((list) => (
            <CollapsibleGroup
              key={list.key}
              title={list.name}
              count={list.count}
              heading={4}
              level={1}
              open={!collapsed.has(list.key)}
              onOpenChange={(open) => {
                setOpen(list.key, open);
              }}
            >
              {list.statusGroups.map((group) => (
                <CollapsibleGroup
                  key={group.key}
                  title={<StatusBadge status={group.status} />}
                  count={group.tasks.length}
                  level={2}
                  open={!collapsed.has(group.key)}
                  onOpenChange={(open) => {
                    setOpen(group.key, open);
                  }}
                >
                  <div className="border-t border-border">
                    {group.tasks.map((task) => (
                      <TaskRow
                        key={task.id}
                        task={task}
                        statuses={list.statuses}
                        today={today}
                        selected={openTaskRef === task.ref}
                        onOpen={onOpenTask}
                        onChange={(patch) => {
                          onChangeTask(task, patch);
                        }}
                      />
                    ))}
                  </div>
                </CollapsibleGroup>
              ))}
            </CollapsibleGroup>
          ))}
        </CollapsibleGroup>
      ))}
    </div>
  );
}

function BlockSection({
  blockKey,
  title,
  hint,
  empty,
  tone = 'default',
  block,
  ...tree
}: TreeProps & { blockKey: WorkBlockKey; title: string; hint: string; empty: string; tone?: 'default' | 'danger'; block: WorkBlock }) {
  return (
    <Section
      title={title}
      count={block.total}
      hint={hint}
      tone={tone}
      collapsible
      open={!tree.collapsed.has(blockKey)}
      onOpenChange={(open) => {
        tree.onCollapsedChange(withCollapsed(tree.collapsed, blockKey, !open));
      }}
    >
      {block.spaces.length === 0 ? (
        <p className="border-t border-border py-3 text-sm text-muted-foreground">{empty}</p>
      ) : (
        <>
          <BlockTree block={block} {...tree} />
          {block.total > block.count ? (
            <p className="py-3 text-sm text-muted-foreground">
              {m.myWork.showing({ shown: block.count, total: block.total })}
            </p>
          ) : null}
        </>
      )}
    </Section>
  );
}

function summaryOf(overdue: WorkBlock, week: WorkBlock, done: WorkBlock): string {
  const parts = [
    overdue.total > 0 ? m.myWork.overdueCount({ count: overdue.total }) : null,
    week.total > 0 ? m.myWork.weekCount({ count: week.total }) : null,
    done.total > 0 ? m.myWork.doneCount({ count: done.total }) : null,
  ].filter((part) => part !== null);
  return m.myWork.summary({ parts: formatList(parts) });
}

export function MyWorkScreen({
  state,
  today,
  weekStart,
  weekEnd,
  overdue,
  week,
  done,
  collapsed,
  onCollapsedChange,
  onWeekChange,
  openTaskRef = null,
  onOpenTask,
  onChangeTask,
  onRetry,
}: MyWorkScreenProps) {
  const nothing = overdue.total === 0 && week.total === 0 && done.total === 0;
  const currentWeek = weekStartOf(today);
  const blocks = [overdue, week, done];
  const tree = { today, collapsed, onCollapsedChange, openTaskRef, onOpenTask, onChangeTask };

  return (
    <Page
      busy={state === 'loading'}
      header={
        <PageHeader
          title={m.myWork.title}
          meta={formatWeekRange(weekStart, weekEnd)}
          description={state === 'ready' ? (nothing ? m.myWork.nothingThisWeek : summaryOf(overdue, week, done)) : null}
        >
          <div role="toolbar" aria-label={m.myWork.weekAndGroups} className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="icon"
              aria-label={m.myWork.previousWeek}
              onClick={() => {
                onWeekChange(addDays(weekStart, -7));
              }}
            >
              <ChevronLeftIcon aria-hidden />
            </Button>
            <Button
              variant="outline"
              size="icon"
              aria-label={m.myWork.nextWeek}
              onClick={() => {
                onWeekChange(addDays(weekStart, 7));
              }}
            >
              <ChevronRightIcon aria-hidden />
            </Button>
            {weekStart === currentWeek ? null : (
              <Button
                variant="outline"
                onClick={() => {
                  onWeekChange(currentWeek);
                }}
              >
                {m.myWork.thisWeek}
              </Button>
            )}
            {state === 'ready' && !nothing ? (
              <>
                <span className="flex-1" />
                <Button
                  variant="ghost"
                  onClick={() => {
                    onCollapsedChange(expandAllGroups(collapsed, blocks));
                  }}
                >
                  {m.myWork.expandAll}
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    onCollapsedChange(collapseAllGroups(collapsed, blocks));
                  }}
                >
                  {m.myWork.collapseAll}
                </Button>
              </>
            ) : null}
          </div>
        </PageHeader>
      }
    >
      {state === 'loading' ? (
        <div className="border-t border-border">
          <TaskRowHeader />
          {Array.from({ length: 6 }, (_, index) => (
            <TaskRowSkeleton key={index} />
          ))}
          <span className="sr-only">{m.myWork.loading}</span>
        </div>
      ) : null}

      {state === 'error' ? (
        <EmptyState
          kind="error"
          title={m.myWork.loadFailed}
          description={m.lists.loadFailedDescription}
          action={
            onRetry ? (
              <Button variant="outline" onClick={onRetry}>
                {m.common.tryAgain}
              </Button>
            ) : null
          }
        />
      ) : null}

      {state === 'ready' && nothing ? (
        <EmptyState
          kind="done"
          title={m.myWork.nothingDueTitle}
          description={m.myWork.nothingDueDescription}
        />
      ) : null}

      {state === 'ready' && !nothing ? (
        <div className="flex flex-col gap-5">
          {overdue.total > 0 ? (
            <BlockSection
              blockKey="overdue"
              title={m.myWork.overdue}
              hint={m.myWork.overdueHint}
              empty={m.myWork.overdueEmpty}
              tone="danger"
              block={overdue}
              {...tree}
            />
          ) : null}
          <BlockSection
            blockKey="week"
            title={m.myWork.week}
            hint={m.myWork.weekHint}
            empty={m.myWork.nothingThisWeek}
            block={week}
            {...tree}
          />
          <BlockSection
            blockKey="done"
            title={m.myWork.done}
            hint={m.myWork.doneHint}
            empty={m.myWork.doneEmpty}
            block={done}
            {...tree}
          />
        </div>
      ) : null}
    </Page>
  );
}
