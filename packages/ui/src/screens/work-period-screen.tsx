import { m } from '@physalis/i18n';
import { cn } from 'cn';
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  FilePenLineIcon,
  FilePlusIcon,
  FileTextIcon,
  FolderIcon,
  FolderInputIcon,
  LayoutGridIcon,
  ListIcon,
  MessageSquareIcon,
  TagIcon,
  Trash2Icon,
  Undo2Icon,
  type LucideIcon,
} from 'lucide-react';

import { Button } from '#components/button';
import { AppLink } from '#components/link';
import { Skeleton } from '#components/skeleton';
import { ActorAvatar } from '#domain/actor-avatar';
import { SessionStateBadge } from '#domain/agent-session-banner';
import { EmptyState } from '#domain/empty-state';
import { RefChip } from '#domain/ref-chip';
import { UndoImportPreview, type UndoImportState } from '#domain/undo-import-preview';
import type { AgentSession, AgentSessionChange, AgentSessionTotals, UndoImportItem } from '#lib/domain';
import { actionText, hasWrites, writesSummary } from '#lib/agent-session-texts';
import { formatDateTime, formatRelativeTime, formatTime } from '#lib/format';
import { focusRing } from '#lib/styles';
import { Callout } from '#patterns/callout';
import { SettingsLayout } from '#patterns/settings-layout';

export type WorkPeriodScreenState = 'loading' | 'ready' | 'error' | 'not-found';

export interface WorkPeriodScreenProps {
  state: WorkPeriodScreenState;
  /** The connection the period belongs to, from the address: its name, for the breadcrumb and the title. */
  connection: { id: string; name: string };
  /** null outside ready. */
  period: AgentSession | null;
  /** What the period created or changed, from the most recent writes to the oldest. */
  changes: AgentSessionChange[];
  now: string;
  /** Preview of "Undo period": open, status and items. */
  undoOpen: boolean;
  undoState: UndoImportState;
  undoItems: UndoImportItem[];
  /** The period has already been undone: the button stays off. */
  undone?: boolean;
  /**
   * There is something to undo. Without this prop, the button is available when the period
   * has writes in the list; with it, only the app decides (the list of writes may be
   * empty or incomplete and there may still be tasks to undo).
   */
  undoAvailable?: boolean;
  /**
   * The totals of the whole period, counted by the server: the summary "N items created, M changes and K comments" uses
   * these numbers even when the list brings only the most recent writes. Without this prop (the simulated mode, in which the
   * list comes in full), the summary counts the list.
   */
  totals?: AgentSessionTotals;
  /** There are writes older than the ones in the list: "View older writes" appears. */
  hasMoreChanges?: boolean;
  loadingMoreChanges?: boolean;
  onLoadMoreChanges?: () => void;
  onUndoOpenChange: (open: boolean) => void;
  onConfirmUndo: () => void;
  onRetryUndo?: () => void;
  onOpenTask: (ref: string) => void;
  onRetry?: () => void;
}

const KIND_ICON: Record<AgentSessionChange['kind'], LucideIcon> = {
  space: LayoutGridIcon,
  folder: FolderIcon,
  list: ListIcon,
  task: FilePlusIcon,
  doc: FileTextIcon,
  tag: TagIcon,
};

const ACTION_ICON: Record<Exclude<AgentSessionChange['action'], 'created'>, LucideIcon> = {
  updated: FilePenLineIcon,
  renamed: FilePenLineIcon,
  commented: MessageSquareIcon,
  archived: ArchiveIcon,
  trashed: Trash2Icon,
  restored: ArchiveRestoreIcon,
  moved: FolderInputIcon,
};

function ChangeRow({ change, onOpenTask }: { change: AgentSessionChange; onOpenTask: (ref: string) => void }) {
  const Icon = change.action === 'created' ? KIND_ICON[change.kind] : ACTION_ICON[change.action];
  return (
    <li className="flex items-start gap-3 border-b border-border py-2.5">
      <span
        aria-hidden
        className={cn(
          'mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-sm',
          change.action === 'created' ? 'bg-diff-added-subtle text-diff-added-foreground' : 'bg-secondary text-secondary-foreground',
        )}
      >
        <Icon className="size-3.5" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
          <span className="text-muted-foreground">{actionText(change)}</span>
          {change.ref && change.kind === 'doc' ? (
            <AppLink
              to={{ kind: 'doc', docId: change.ref }}
              className={cn('inline-flex min-w-0 items-center gap-1.5 rounded-xs hover:underline', focusRing)}
            >
              <RefChip code={change.ref} />
              <span className="truncate font-semibold text-foreground">{change.title}</span>
            </AppLink>
          ) : change.ref ? (
            <button
              type="button"
              className={cn('inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-xs text-left hover:underline', focusRing)}
              onClick={() => {
                if (change.ref) onOpenTask(change.ref);
              }}
            >
              <RefChip code={change.ref} />
              <span className="truncate font-semibold text-foreground">{change.title}</span>
            </button>
          ) : (
            <span className="font-semibold text-foreground">{change.title}</span>
          )}
        </p>
        {change.detail ? <p className="text-xs text-foreground first-letter:uppercase">{change.detail}</p> : null}
        {change.location === '' ? null : <p className="text-xs text-muted-foreground">{change.location}</p>}
      </div>
      {change.at === null ? null : (
        <time dateTime={change.at} title={formatDateTime(change.at)} className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {formatTime(change.at)}
        </time>
      )}
    </li>
  );
}

function Facts({ period, connectionId, now }: { period: AgentSession; connectionId: string; now: string }) {
  const facts = [
    { label: m.connections.factAgent, value: <ActorAvatar actor={period.agent} size="xs" showName /> },
    {
      label: m.connections.connection,
      value: (
        <AppLink to={{ kind: 'connection', connectionId }} className={cn('truncate rounded-xs font-semibold hover:underline', focusRing)}>
          {period.name}
        </AppLink>
      ),
    },
    { label: m.connections.connectionCreatedBy, value: <ActorAvatar actor={period.authorizedBy} size="xs" showName /> },
    { label: m.connections.start, value: <span className="tabular-nums">{formatDateTime(period.startedAt)}</span> },
    {
      label: m.connections.lastWrite,
      value: (
        <span className="tabular-nums" title={formatDateTime(period.lastWriteAt)}>
          {period.state === 'open' ? formatRelativeTime(period.lastWriteAt, now) : formatDateTime(period.lastWriteAt)}
        </span>
      ),
    },
    {
      label: m.connections.end,
      value: <span className="tabular-nums">{period.state === 'open' ? m.connections.periodOpen : formatDateTime(period.endedAt ?? period.lastWriteAt)}</span>,
    },
  ];
  return (
    <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
      {facts.map((fact) => (
        <div key={fact.label} className="flex min-h-8 min-w-0 items-center gap-3">
          <dt className="w-36 shrink-0 text-sm text-muted-foreground">{fact.label}</dt>
          <dd className="flex min-w-0 flex-1 text-sm text-foreground">{fact.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function WorkPeriodScreen({
  state,
  connection,
  period,
  changes,
  now,
  undoOpen,
  undoState,
  undoItems,
  undone = false,
  undoAvailable,
  totals,
  hasMoreChanges = false,
  loadingMoreChanges = false,
  onLoadMoreChanges,
  onUndoOpenChange,
  onConfirmUndo,
  onRetryUndo,
  onOpenTask,
  onRetry,
}: WorkPeriodScreenProps) {
  const ready = state === 'ready' && period !== null;
  const created = totals?.created ?? changes.filter((change) => change.action === 'created').length;
  const updated = totals?.updated ?? changes.filter((change) => change.action === 'updated').length;
  const commented = totals?.commented ?? changes.filter((change) => change.action === 'commented').length;
  const renamed = totals?.renamed ?? changes.filter((change) => change.action === 'renamed').length;
  const archived = totals?.archived ?? changes.filter((change) => change.action === 'archived').length;
  const trashed = totals?.trashed ?? changes.filter((change) => change.action === 'trashed').length;
  const restored = totals?.restored ?? changes.filter((change) => change.action === 'restored').length;
  const moved = totals?.moved ?? changes.filter((change) => change.action === 'moved').length;
  const counted: AgentSessionTotals = { created, updated, commented, renamed, archived, trashed, restored, moved };

  const actions = ready ? (
    <>
      <Button
        variant="outline"
        disabled={undone || !(undoAvailable ?? changes.length > 0)}
        onClick={() => {
          onUndoOpenChange(true);
        }}
      >
        <Undo2Icon />
        {undone ? m.connections.periodUndone : m.connections.undoPeriod}
      </Button>
    </>
  ) : null;

  return (
    <SettingsLayout
      section="connections"
      breadcrumb={[
        { label: m.connections.title, to: { kind: 'settings', section: 'connections' } },
        { label: connection.name, to: { kind: 'connection', connectionId: connection.id } },
      ]}
      title={m.connections.workPeriod}
      meta={ready ? <SessionStateBadge state={period.state} /> : null}
      actions={actions}
      busy={state === 'loading'}
    >
      {state === 'loading' ? (
        <div className="flex flex-col gap-6" aria-busy>
          <div className="grid gap-3 sm:grid-cols-2">
            {Array.from({ length: 4 }, (_, index) => (
              <div key={index} className="flex items-center gap-3">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-4 w-32" />
              </div>
            ))}
          </div>
          <div className="flex flex-col gap-3">
            {Array.from({ length: 4 }, (_, index) => (
              <Skeleton key={index} className="h-6 w-full" />
            ))}
          </div>
          <span className="sr-only">{m.connections.loadingPeriod}</span>
        </div>
      ) : null}

      {state === 'error' ? (
        <EmptyState
          kind="error"
          title={m.connections.periodErrorTitle}
          description={m.common.nothingChangedTryAgain}
          action={
            onRetry ? (
              <Button variant="outline" onClick={onRetry}>
                {m.common.tryAgain}
              </Button>
            ) : null
          }
        />
      ) : null}

      {state === 'not-found' ? (
        <EmptyState
          kind="no-results"
          title={m.connections.periodNotFoundTitle}
          description={m.connections.periodNotFoundDescription}
          action={
            <Button asChild variant="outline">
              <AppLink to={{ kind: 'connection', connectionId: connection.id }}>{m.connections.viewConnection}</AppLink>
            </Button>
          }
        />
      ) : null}

      {ready ? (
        <>
          <Facts period={period} connectionId={connection.id} now={now} />

          {period.state === 'open' ? (
            <Callout tone="info" title={m.connections.openPeriodTitle}>
              {m.connections.openPeriodDescription}
            </Callout>
          ) : null}

          <section aria-labelledby="period-writes" className="flex flex-col gap-2">
            <div className="flex flex-wrap items-baseline gap-x-3">
              <h2 id="period-writes" className="text-lg font-bold text-foreground">
                {m.connections.whatAgentDid}
              </h2>
              {changes.length > 0 || hasWrites(counted) ? (
                <p className="text-sm text-muted-foreground">{writesSummary(counted)}</p>
              ) : null}
            </div>
            {changes.length === 0 ? (
              <p className="border-t border-border py-3 text-sm text-muted-foreground">
                {period.state === 'open' ? m.connections.nothingYet : m.connections.nothingWritten}
              </p>
            ) : (
              <ul className="border-t border-border">
                {changes.map((change) => (
                  <ChangeRow key={change.id} change={change} onOpenTask={onOpenTask} />
                ))}
              </ul>
            )}
            {hasMoreChanges && onLoadMoreChanges ? (
              <div className="flex justify-center pt-1">
                <Button variant="outline" size="sm" loading={loadingMoreChanges} onClick={onLoadMoreChanges}>
                  {m.connections.olderWrites}
                </Button>
              </div>
            ) : null}
          </section>

          <UndoImportPreview
            open={undoOpen}
            onOpenChange={onUndoOpenChange}
            state={undoState}
            agent={period.agent}
            items={undoItems}
            onConfirm={onConfirmUndo}
            {...(onRetryUndo ? { onRetry: onRetryUndo } : {})}
          />
        </>
      ) : null}
    </SettingsLayout>
  );
}
