import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { PlusIcon, SparklesIcon } from 'lucide-react';
import { useState } from 'react';

import { Button } from '#components/button';
import { Input } from '#components/input';
import { PriorityGlyph } from '#domain/priority-badge';
import { RefChip } from '#domain/ref-chip';
import { StatusGlyph } from '#domain/status-badge';
import type { Status, TaskAi, TaskPatch, TaskSummary } from '#lib/domain';
import { formatShortDate } from '#lib/format';
import { focusRing } from '#lib/styles';

import { SectionHeading } from './shared';
import { SubtaskSuggestion } from './subtask-suggestion';

export function SubtaskList({
  items,
  statuses,
  today,
  onOpenTask,
  onSubtaskChange,
  onCreateSubtask,
  onCreateSubtasks,
  ai,
}: {
  items: TaskSummary[];
  statuses: Status[];
  today: string;
  onOpenTask?: ((ref: string) => void) | undefined;
  onSubtaskChange?: ((ref: string, patch: TaskPatch) => void) | undefined;
  onCreateSubtask?: ((title: string) => void) | undefined;
  onCreateSubtasks?: ((titles: string[]) => void) | undefined;
  ai?: TaskAi | undefined;
}) {
  const [draft, setDraft] = useState('');
  const closedCount = items.filter((item) => item.status.group === 'closed').length;
  const firstClosed = statuses.find((status) => status.group === 'closed');
  const firstOpen = statuses.find((status) => status.group === 'not-started');

  return (
    <section aria-labelledby="panel-subtasks">
      <SectionHeading
        aside={
          <>
          {items.length > 0 ? (
            <span className="flex items-center gap-2 text-xs text-muted-foreground">
              {m.tasks.subtasksDone({ closed: closedCount, total: items.length })}
              <span className="flex gap-0.5" aria-hidden>
                {items.slice(0, 12).map((item, index) => (
                  <span
                    key={item.id}
                    className={cn('h-1.5 w-2.5 rounded-xs', index < closedCount ? 'bg-status-closed' : 'bg-secondary')}
                  />
                ))}
              </span>
            </span>
          ) : null}
          {ai && onCreateSubtask ? (
            <Button
              variant="outline"
              size="xs"
              className="ml-auto"
              disabled={ai.subtasks.status === 'generating'}
              onClick={() => {
                ai.onGenerate('subtasks');
              }}
            >
              <SparklesIcon />
              {m.tasks.suggestSubtasks}
            </Button>
          ) : null}
          </>
        }
      >
        <span id="panel-subtasks">{m.tasks.subtasks}</span>
      </SectionHeading>

      {ai && onCreateSubtask ? (
        <SubtaskSuggestion
          key={ai.subtasks.status === 'ready' ? ai.subtasks.result.join('|') : ai.subtasks.status}
          run={ai.subtasks}
          onCreate={(titles) => {
            if (onCreateSubtasks) onCreateSubtasks(titles);
            else for (const title of titles) onCreateSubtask(title);
            ai.onDiscard('subtasks');
          }}
          onRegenerate={() => {
            ai.onGenerate('subtasks');
          }}
          onDiscard={() => {
            ai.onDiscard('subtasks');
          }}
        />
      ) : null}

      <ul className="flex flex-col border-t border-border">
        {items.map((item) => {
          const closed = item.status.group === 'closed';
          const target = closed ? firstOpen : firstClosed;
          return (
            <li key={item.id} className="flex min-h-9 items-center gap-2 border-b border-border">
              <button
                type="button"
                disabled={!onSubtaskChange || !target}
                aria-label={closed ? m.tasks.reopen({ ref: item.ref }) : m.tasks.complete({ ref: item.ref })}
                onClick={() => {
                  if (target) onSubtaskChange?.(item.ref, { statusId: target.id });
                }}
                className={cn(
                  'flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-sm hover:bg-accent disabled:cursor-default',
                  focusRing,
                )}
              >
                <StatusGlyph group={item.status.group} color={item.status.color} />
              </button>
              <RefChip code={item.ref} />
              <button
                type="button"
                disabled={!onOpenTask}
                onClick={() => {
                  onOpenTask?.(item.ref);
                }}
                className={cn(
                  'min-w-0 flex-1 cursor-pointer truncate rounded-xs text-left text-sm font-semibold hover:underline hover:decoration-border hover:underline-offset-4',
                  closed && 'text-muted-foreground line-through decoration-muted-foreground/50',
                  focusRing,
                )}
              >
                {item.title}
              </button>
              <PriorityGlyph priority={item.priority} />
              <span className="w-16 text-right text-xs tabular-nums text-muted-foreground">
                {item.dueDate ? formatShortDate(item.dueDate, today) : ''}
              </span>
            </li>
          );
        })}
      </ul>

      {onCreateSubtask ? (
        <form
          className="mt-2 flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const title = draft.trim();
            if (title === '') return;
            onCreateSubtask(title);
            setDraft('');
          }}
        >
          <PlusIcon aria-hidden className="ml-1.5 size-4 shrink-0 text-muted-foreground" />
          <Input
            aria-label={m.tasks.newSubtask}
            placeholder={m.tasks.addSubtaskPlaceholder}
            className="h-8 border-transparent bg-transparent shadow-none hover:border-input"
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
            }}
          />
          {draft.trim() !== '' ? (
            <Button type="submit" size="sm">
              {m.tasks.create}
            </Button>
          ) : null}
        </form>
      ) : null}
    </section>
  );
}
