import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { LockIcon, LockOpenIcon, XIcon } from 'lucide-react';

import { Button } from '#components/button';
import {
  DEPENDENCY_KIND_LABEL,
  type DependencyChange,
  type DependencyKind,
  type TaskDependency,
  type TaskLinkTarget,
} from '#lib/domain';
import { focusRing } from '#lib/styles';
import { groupDependencies } from '#lib/workspace';

import { DependencyPicker, type DependencySearch } from './dependency-picker';
import { RefChip } from './ref-chip';
import { StatusBadge } from './status-badge';

interface DependencyListProps {
  items: TaskDependency[];
  /** Ref of the open task. */
  ownRef: string;
  /** Tasks the picker offers; without them, or without onChange, the list is read-only. */
  candidates?: TaskLinkTarget[];
  /** Server-side search of the picker; without it, the picker filters `candidates` on the client. */
  search?: DependencySearch;
  onChange?: (change: DependencyChange) => void;
  onOpenTask?: (ref: string) => void;
  className?: string;
}

const KIND_HINT: Record<DependencyKind, string> = {
  'blocked-by': m.tasks.hintBlockedBy,
  blocks: m.tasks.hintBlocks,
  related: m.tasks.hintRelated,
};

function Row({
  item,
  onOpenTask,
  onRemove,
}: {
  item: TaskDependency;
  onOpenTask?: ((ref: string) => void) | undefined;
  onRemove?: (() => void) | undefined;
}) {
  const closed = item.task.status.group === 'closed';
  const Mark = item.kind === 'related' ? null : closed ? LockOpenIcon : LockIcon;
  return (
    <li data-slot="dependency" data-kind={item.kind} className="group/dependency flex min-h-9 items-center gap-2 border-b border-border">
      {Mark ? (
        <Mark aria-hidden className={cn('size-3.5 shrink-0', closed ? 'text-muted-foreground' : 'text-warning')} />
      ) : (
        <span aria-hidden className="size-3.5 shrink-0" />
      )}
      <RefChip code={item.task.ref} />
      <button
        type="button"
        disabled={!onOpenTask}
        title={item.task.location}
        onClick={() => {
          onOpenTask?.(item.task.ref);
        }}
        className={cn(
          'min-w-0 flex-1 cursor-pointer truncate rounded-xs text-left text-base hover:underline disabled:cursor-default disabled:no-underline',
          closed && 'text-muted-foreground line-through decoration-muted-foreground/50',
          focusRing,
        )}
      >
        {item.task.title}
      </button>
      <StatusBadge status={item.task.status} variant="inline" className="hidden shrink-0 text-xs @lg:inline-flex" />
      <StatusBadge status={item.task.status} variant="inline" iconOnly className="shrink-0 @lg:hidden" />
      {onRemove ? (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={m.tasks.removeLink({ ref: item.task.ref })}
          className="text-muted-foreground"
          onClick={onRemove}
        >
          <XIcon />
        </Button>
      ) : null}
    </li>
  );
}

function DependencyList({ items, ownRef, candidates, search, onChange, onOpenTask, className }: DependencyListProps) {
  const groups = groupDependencies(items).filter((group) => group.items.length > 0);
  const picker =
    onChange && candidates ? (
      <DependencyPicker
        candidates={candidates}
        ownRef={ownRef}
        existing={items}
        {...(search ? { search } : {})}
        onAdd={(kind, ref) => {
          onChange({ kind: 'add', link: kind, ref });
        }}
      />
    ) : null;

  return (
    <div data-slot="dependency-list" className={cn('@container flex flex-col gap-3', className)}>
      {groups.length === 0 ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <p className="min-w-0 flex-1 basis-56 text-sm text-muted-foreground">
            {m.tasks.noLinks}
          </p>
          {picker}
        </div>
      ) : (
        <>
          {groups.map((group, index) => (
            <section key={group.kind} aria-label={m.tasks.groupTasks({ kind: DEPENDENCY_KIND_LABEL[group.kind], count: group.items.length })}>
              <div className="flex min-h-7 items-center gap-2 pb-1">
                <h4 className="text-sm font-semibold text-foreground">{DEPENDENCY_KIND_LABEL[group.kind]}</h4>
                <span className="text-xs text-muted-foreground tabular-nums">{group.items.length}</span>
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{KIND_HINT[group.kind]}</span>
                {index === 0 ? picker : null}
              </div>
              <ul className="flex flex-col border-t border-border">
                {group.items.map((item) => (
                  <Row
                    key={item.id}
                    item={item}
                    onOpenTask={onOpenTask}
                    onRemove={
                      onChange
                        ? () => {
                            onChange({ kind: 'remove', id: item.id });
                          }
                        : undefined
                    }
                  />
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
    </div>
  );
}

export { DependencyList, type DependencyListProps };
