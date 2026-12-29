import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { ChevronRightIcon, PencilIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { Badge } from '#components/badge';
import { Button } from '#components/button';
import { ConfirmDialog } from '#components/confirm-dialog';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '#components/dialog';
import { AppLink } from '#components/link';
import { RichMessage } from '#components/rich-message';
import { Skeleton } from '#components/skeleton';
import { ActorAvatar } from '#domain/actor-avatar';
import { SessionStateBadge } from '#domain/agent-session-banner';
import { EmptyState } from '#domain/empty-state';
import { PathText } from '#domain/hierarchy-picker';
import { CONNECTION_KIND_LABEL, connectionState, permissionsSummary, validityText } from '#lib/connection-summary';
import {
  CONNECTION_SCOPE_HELP,
  CONNECTION_SCOPE_LABEL,
  CONNECTION_SCOPES,
  type AgentSession,
  type Connection,
  type ConnectionEdit,
  type SpaceNode,
} from '#lib/domain';
import { formatDateAndTime, formatRelativeTime } from '#lib/format';
import { focusRing } from '#lib/styles';
import { periodInterval, periodWritesText } from '#lib/work-period-texts';
import { Callout } from '#patterns/callout';
import { SettingsLayout } from '#patterns/settings-layout';

import { ConnectionForm } from './connections/connection-form';

export type ConnectionScreenState = 'loading' | 'ready' | 'error' | 'not-found';

export interface ConnectionScreenProps {
  state: ConnectionScreenState;
  /** null outside ready. */
  connection: Connection | null;
  /** The work periods of the connection, from the most recent to the oldest. */
  periods: AgentSession[];
  /** The periods are still loading or did not load: the connection shows, and the activity says so. */
  periodsState?: 'loading' | 'ready' | 'error';
  /** There are older periods beyond the ones shown (the list is paginated on the server): "Load more" appears. */
  hasMorePeriods?: boolean;
  /** The next page of periods is loading. */
  loadingMorePeriods?: boolean;
  /** The next page of periods did not load; the ones already here remain valid. */
  loadMorePeriodsError?: boolean;
  onLoadMorePeriods?: () => void;
  /** The tree of the workspace, to choose the places in the edit dialog. */
  spaces: SpaceNode[];
  now: string;
  revoking?: boolean;
  /** Saves an edit: resolves with the refusal in text (the dialog stays open and shows it) or null (the dialog closes). */
  onUpdate: (edit: ConnectionEdit) => Promise<string | null>;
  onRevoke: () => void;
  onRetry?: () => void;
  /** Opens with the edit dialog already open (for the stories). */
  defaultEditOpen?: boolean;
}

function Facts({ connection, now }: { connection: Connection; now: string }) {
  const state = connectionState(connection, now);
  const facts = [
    { label: m.connections.factType, value: <span>{CONNECTION_KIND_LABEL[connection.kind]}</span> },
    ...(connection.client === null
      ? []
      : [
          {
            label: m.connections.factApp,
            value: (
              <span className="min-w-0 truncate">
                <RichMessage
                  text={m.connections.appAtHost}
                  marks={{
                    name: () => connection.client?.name,
                    muted: (children) => <span className="text-muted-foreground">{children}</span>,
                    host: () => connection.client?.redirectHost,
                  }}
                />
              </span>
            ),
          },
        ]),
    { label: m.connections.factAgent, value: <ActorAvatar actor={connection.agent} size="xs" showName /> },
    { label: m.connections.createdBy, value: <ActorAvatar actor={connection.createdBy} size="xs" showName /> },
    { label: m.connections.createdAt, value: <span className="tabular-nums">{formatDateAndTime(connection.createdAt)}</span> },
    {
      label: m.connections.lastUsed,
      value:
        connection.lastUsedAt === null ? (
          <span className="text-muted-foreground">{m.connections.neverUsed}</span>
        ) : (
          <span className="tabular-nums" title={formatDateAndTime(connection.lastUsedAt)}>
            {formatRelativeTime(connection.lastUsedAt, now)}
          </span>
        ),
    },
    { label: m.connections.validity, value: <span className={state === 'expired' ? 'font-semibold text-destructive' : undefined}>{validityText(connection, now)}</span> },
  ];
  return (
    <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
      {facts.map((fact) => (
        <div key={fact.label} className="flex min-h-8 min-w-0 items-center gap-3">
          <dt className="w-24 shrink-0 text-sm text-muted-foreground">{fact.label}</dt>
          <dd className="flex min-w-0 flex-1 text-sm text-foreground">{fact.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function SectionHeader({ id, title, action }: { id: string; title: string; action?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <h2 id={id} className="text-lg font-bold text-foreground">
        {title}
      </h2>
      {action}
    </div>
  );
}

function PermissionsSection({ connection, onEdit }: { connection: Connection; onEdit: (() => void) | null }) {
  const granted = CONNECTION_SCOPES.filter((scope) => connection.scopes.includes(scope));
  return (
    <section aria-labelledby="connection-permissions-title" className="flex flex-col gap-2">
      <SectionHeader
        id="connection-permissions-title"
        title={m.connections.permissions}
        action={
          onEdit ? (
            <Button variant="outline" size="sm" aria-label={m.connections.editPermissions} onClick={onEdit}>
              <PencilIcon />
              {m.common.edit}
            </Button>
          ) : null
        }
      />
      <p className="text-sm text-foreground">
        {permissionsSummary(connection.scopes)}
        <span className="text-muted-foreground">
          {granted.length === 0 ? m.connections.noWriteNote : m.connections.writeNote}
        </span>
      </p>
      {granted.length === 0 ? null : (
        <ul className="border-t border-border">
          {granted.map((scope) => (
            <li key={scope} className="flex flex-col gap-0.5 border-b border-border py-2">
              <span className="text-sm font-semibold text-foreground">{CONNECTION_SCOPE_LABEL[scope]}</span>
              <span className="text-xs text-pretty text-muted-foreground">{CONNECTION_SCOPE_HELP[scope]}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function PlacesSection({ connection, onEdit }: { connection: Connection; onEdit: (() => void) | null }) {
  return (
    <section aria-labelledby="connection-places-title" className="flex flex-col gap-2">
      <SectionHeader
        id="connection-places-title"
        title={m.connections.places}
        action={
          onEdit ? (
            <Button variant="outline" size="sm" aria-label={m.connections.editPlaces} onClick={onEdit}>
              <PencilIcon />
              {m.common.edit}
            </Button>
          ) : null
        }
      />
      <ul className="border-t border-border">
        {connection.places.map((place, index) => (
          <li key={place.target.kind === 'workspace' ? 'workspace' : `${place.target.kind}-${place.target.id}-${String(index)}`} className="flex min-h-9 items-center border-b border-border py-2 text-sm">
            {place.target.kind === 'workspace' ? (
              <span className="font-semibold text-foreground">{m.connections.wholeWorkspace}</span>
            ) : place.path.length === 0 ? (
              <span className="text-muted-foreground">{m.connections.placeGone}</span>
            ) : (
              <PathText path={place.path} />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function PeriodRow({ connectionId, period, now }: { connectionId: string; period: AgentSession; now: string }) {
  return (
    <li className="border-b border-border">
      <AppLink
        to={{ kind: 'work-period', connectionId, periodId: period.id }}
        className={cn('group/period flex items-center gap-3 rounded-sm py-3 pr-1 transition-colors duration-fast hover:bg-accent/40', focusRing)}
      >
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="text-sm font-semibold text-foreground tabular-nums">{periodInterval(period, now)}</span>
            {period.state === 'open' ? <SessionStateBadge state="open" /> : null}
          </p>
          <p className="text-xs text-pretty text-muted-foreground">{periodWritesText(period.totals)}</p>
        </div>
        <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground group-hover/period:text-foreground" />
      </AppLink>
    </li>
  );
}

function ActivitySection({
  connection,
  periods,
  periodsState,
  hasMore,
  loadingMore,
  loadMoreError,
  onLoadMore,
  now,
}: {
  connection: Connection;
  periods: AgentSession[];
  periodsState: 'loading' | 'ready' | 'error';
  hasMore: boolean;
  loadingMore: boolean;
  loadMoreError: boolean;
  onLoadMore: (() => void) | undefined;
  now: string;
}) {
  return (
    <section aria-labelledby="connection-activity-title" className="flex flex-col gap-2">
      <SectionHeader id="connection-activity-title" title={m.connections.activity} />
      <p className="text-sm text-pretty text-muted-foreground">
        {m.connections.activityDescription}
      </p>
      {periodsState === 'loading' ? (
        <div className="flex flex-col gap-3 border-t border-border pt-3" aria-busy>
          {Array.from({ length: 3 }, (_, index) => (
            <div key={index} className="flex flex-col gap-1.5">
              <Skeleton className="h-4 w-64" />
              <Skeleton className="h-3.5 w-48" />
            </div>
          ))}
          <span className="sr-only">{m.connections.activityLoading}</span>
        </div>
      ) : null}
      {periodsState === 'error' ? <Callout tone="error" title={m.connections.activityErrorTitle}>{m.connections.activityErrorDescription}</Callout> : null}
      {periodsState === 'ready' && periods.length === 0 ? (
        <p className="border-t border-border py-3 text-sm text-muted-foreground">{m.connections.activityEmpty}</p>
      ) : null}
      {periodsState === 'ready' && periods.length > 0 ? (
        <ul aria-label={m.connections.workPeriods} className="border-t border-border">
          {periods.map((period) => (
            <PeriodRow key={period.id} connectionId={connection.id} period={period} now={now} />
          ))}
        </ul>
      ) : null}
      {periodsState === 'ready' && (hasMore || loadMoreError) ? (
        loadMoreError ? (
          <Callout
            tone="error"
            title={m.connections.olderPeriodsErrorTitle}
            actions={
              onLoadMore ? (
                <Button size="sm" variant="outline" onClick={onLoadMore}>
                  {m.common.tryAgain}
                </Button>
              ) : null
            }
          >
            {m.connections.olderPeriodsErrorDescription}
          </Callout>
        ) : (
          <div>
            <Button variant="outline" size="sm" loading={loadingMore} onClick={onLoadMore} disabled={!onLoadMore}>
              {loadingMore ? m.common.loading : m.common.loadMore}
            </Button>
          </div>
        )
      ) : null}
    </section>
  );
}

export function ConnectionScreen({
  state,
  connection,
  periods,
  periodsState = 'ready',
  hasMorePeriods = false,
  loadingMorePeriods = false,
  loadMorePeriodsError = false,
  onLoadMorePeriods,
  spaces,
  now,
  revoking = false,
  onUpdate,
  onRevoke,
  onRetry,
  defaultEditOpen = false,
}: ConnectionScreenProps) {
  const [editOpen, setEditOpen] = useState(defaultEditOpen);
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const ready = state === 'ready' && connection !== null;
  const connectionNow = ready ? connectionState(connection, now) : 'active';
  const working = ready && connectionNow !== 'revoked';
  const openEdit = working
    ? () => {
        setUpdateError(null);
        setEditOpen(true);
      }
    : null;

  function save(edit: ConnectionEdit) {
    setSaving(true);
    setUpdateError(null);
    void onUpdate(edit).then((refusal) => {
      setSaving(false);
      if (refusal === null) setEditOpen(false);
      else setUpdateError(refusal);
    });
  }

  return (
    <SettingsLayout
      section="connections"
      breadcrumb={[{ label: m.connections.title, to: { kind: 'settings', section: 'connections' } }]}
      title={ready ? connection.name : m.connections.connection}
      meta={
        ready ? (
          <>
            {connection.openPeriod !== null && connectionNow === 'active' ? <SessionStateBadge state="open" /> : null}
            {connectionNow === 'expired' ? <Badge variant="destructive">{m.connections.expired}</Badge> : null}
            {connectionNow === 'revoked' ? <Badge variant="secondary">{m.connections.revoked}</Badge> : null}
          </>
        ) : null
      }
      actions={
        working ? (
          <Button
            variant="outline"
            loading={revoking}
            onClick={() => {
              setRevokeOpen(true);
            }}
          >
            {m.connections.revoke}
          </Button>
        ) : null
      }
      busy={state === 'loading'}
    >
      {state === 'loading' ? (
        <div className="flex flex-col gap-6" aria-busy>
          <div className="grid gap-3 sm:grid-cols-2">
            {Array.from({ length: 6 }, (_, index) => (
              <div key={index} className="flex items-center gap-3">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-4 w-32" />
              </div>
            ))}
          </div>
          <Skeleton className="h-24 w-full" />
          <span className="sr-only">{m.connections.loadingConnection}</span>
        </div>
      ) : null}

      {state === 'error' ? (
        <EmptyState
          kind="error"
          title={m.connections.errorTitle}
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
          title={m.connections.notFoundTitle}
          description={m.connections.notFoundDescription}
          action={
            <Button asChild variant="outline">
              <AppLink to={{ kind: 'settings', section: 'connections' }}>{m.connections.viewConnections}</AppLink>
            </Button>
          }
        />
      ) : null}

      {ready ? (
        <>
          <Facts connection={connection} now={now} />

          {connectionNow === 'revoked' ? (
            <Callout tone="warning" title={m.connections.revokedTitle}>
              {m.connections.revokedDescription}
            </Callout>
          ) : null}
          {connectionNow === 'expired' ? (
            <Callout tone="warning" title={m.connections.expiredTitle}>
              {m.connections.expiredDescription}
            </Callout>
          ) : null}

          <PermissionsSection connection={connection} onEdit={openEdit} />
          <PlacesSection connection={connection} onEdit={openEdit} />
          <ActivitySection
            connection={connection}
            periods={periods}
            periodsState={periodsState}
            hasMore={hasMorePeriods}
            loadingMore={loadingMorePeriods}
            loadMoreError={loadMorePeriodsError}
            onLoadMore={onLoadMorePeriods}
            now={now}
          />

          <Dialog
            open={editOpen}
            onOpenChange={(next) => {
              setEditOpen(next);
              if (!next) setUpdateError(null);
            }}
          >
            <DialogContent className="max-w-lg">
              <DialogHeader>
                <DialogTitle>{m.connections.editTitle({ name: connection.name })}</DialogTitle>
                <DialogDescription>{m.connections.editDescription}</DialogDescription>
              </DialogHeader>
              <ConnectionForm
                key={connection.id}
                connection={connection}
                spaces={spaces}
                submitting={saving}
                error={updateError}
                onCancel={() => {
                  setEditOpen(false);
                  setUpdateError(null);
                }}
                onSubmit={(input) => {
                  save({ name: input.name, scopes: input.scopes, places: input.places });
                }}
              />
            </DialogContent>
          </Dialog>

          <ConfirmDialog
            open={revokeOpen}
            onOpenChange={setRevokeOpen}
            title={m.connections.revokeTitle({ name: connection.name })}
            description={m.connections.revokeDescription({ agent: connection.agent.name })}
            confirmLabel={m.connections.revoke}
            cancelLabel={m.connections.keep}
            onConfirm={() => {
              setRevokeOpen(false);
              onRevoke();
            }}
          />
        </>
      ) : null}
    </SettingsLayout>
  );
}
