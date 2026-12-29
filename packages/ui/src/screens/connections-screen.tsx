import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { ChevronRightIcon, PlugIcon, PlusIcon } from 'lucide-react';
import { useState } from 'react';

import { Badge } from '#components/badge';
import { Button } from '#components/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '#components/dialog';
import { AppLink } from '#components/link';
import { RichMessage } from '#components/rich-message';
import { Skeleton } from '#components/skeleton';
import { SessionStateBadge } from '#domain/agent-session-banner';
import { EmptyState } from '#domain/empty-state';
import { connectionState, permissionsSummary, placesSummary, validityText } from '#lib/connection-summary';
import type { Connection, CopyKind, CreatedConnection, NewConnectionInput, ScreenState, SpaceNode } from '#lib/domain';
import { formatRelativeTime } from '#lib/format';
import { focusRing } from '#lib/styles';
import { SettingsLayout } from '#patterns/settings-layout';
import { useHelpOpen } from '#patterns/help-sheet';

import { ConnectionCreated } from './connections/connection-created';
import { ConnectionForm } from './connections/connection-form';
import { ConnectionHelp } from './connections/connection-help';

export interface ConnectionsScreenProps {
  state: ScreenState;
  /** The connections of the workspace, the revoked ones too. */
  connections: Connection[];
  /** The tree of the workspace, to choose the places of a new connection. */
  spaces: SpaceNode[];
  now: string;
  /** Address of the MCP server, for the commands of each client. */
  serverUrl?: string;
  /** Newly created connection: the dialog shows the token and the commands until the person closes it. */
  createdConnection?: CreatedConnection | null;
  creating?: boolean;
  /** Error when creating, shown in the dialog. */
  createError?: string | null;
  onCreate: (input: NewConnectionInput) => void;
  /** The create dialog closed, with or without a created connection: the container discards the token text and the error of the form. */
  onCloseCreate: () => void;
  onCopy: (text: string, what: CopyKind) => void;
  onRetry?: () => void;
  /** Opens the "How it works" panel from outside, as in the screens mounted for the stories. Without this, the screen manages the panel itself. */
  helpOpen?: boolean;
  onHelpOpenChange?: (open: boolean) => void;
  /** Opens with the create dialog already open (for the stories). */
  defaultCreateOpen?: boolean;
}

function ConnectionRow({ connection, now }: { connection: Connection; now: string }) {
  const state = connectionState(connection, now);
  return (
    <li className="border-b border-border">
      <AppLink
        to={{ kind: 'connection', connectionId: connection.id }}
        className={cn(
          'group/connection flex flex-col gap-2 rounded-sm py-3 pr-1 transition-colors duration-fast hover:bg-accent/40 sm:flex-row sm:items-center sm:gap-4',
          state === 'revoked' && 'opacity-70',
          focusRing,
        )}
      >
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <span aria-hidden className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-secondary text-secondary-foreground">
            <PlugIcon className="size-4" />
          </span>
          <div className="flex min-w-0 flex-col gap-1">
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="truncate text-sm font-bold text-foreground">{connection.name}</span>
              {connection.openPeriod === null || state !== 'active' ? null : <SessionStateBadge state="open" />}
              {state === 'expired' ? <Badge variant="destructive">{m.connections.expired}</Badge> : null}
              {state === 'revoked' ? <Badge variant="secondary">{m.connections.revoked}</Badge> : null}
              {connection.kind === 'oauth' ? <Badge variant="outline">{m.connections.kindApp}</Badge> : null}
            </p>
            <p className="text-xs text-pretty text-foreground">
              <RichMessage
                text={m.connections.rowSummary}
                marks={{
                  permissions: () => permissionsSummary(connection.scopes),
                  muted: (children) => <span className="text-muted-foreground">{children}</span>,
                  places: () => placesSummary(connection.places),
                }}
              />
            </p>
            {connection.client === null ? null : (
              <p className="text-xs text-pretty text-muted-foreground">
                {m.connections.appAt({ name: connection.client.name, host: connection.client.redirectHost })}
              </p>
            )}
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-0.5 pl-10 text-xs sm:flex sm:shrink-0 sm:pl-0 sm:whitespace-nowrap">
          <div className="sm:w-24">
            <dt className="text-muted-foreground">{m.connections.lastUsed}</dt>
            <dd className="text-foreground tabular-nums">
              {connection.lastUsedAt === null ? <span className="text-muted-foreground">{m.connections.neverUsed}</span> : formatRelativeTime(connection.lastUsedAt, now)}
            </dd>
          </div>
          <div className="sm:w-40">
            <dt className="text-muted-foreground">{m.connections.validity}</dt>
            <dd className={state === 'expired' ? 'font-semibold text-destructive' : 'text-foreground'}>{validityText(connection, now)}</dd>
          </div>
        </dl>
        <ChevronRightIcon aria-hidden className="hidden size-4 shrink-0 text-muted-foreground group-hover/connection:text-foreground sm:block" />
      </AppLink>
    </li>
  );
}

function ConnectionGroup({ title, connections, now }: { title?: string; connections: Connection[]; now: string }) {
  return (
    <section aria-label={title ?? m.connections.title} className="flex flex-col">
      {title === undefined ? null : (
        <h2 className="flex items-baseline gap-2 pb-2">
          <span className="text-lg font-bold text-foreground">{title}</span>
          <span className="text-sm text-muted-foreground tabular-nums">{connections.length}</span>
        </h2>
      )}
      <ul className="border-t border-border">
        {connections.map((connection) => (
          <ConnectionRow key={connection.id} connection={connection} now={now} />
        ))}
      </ul>
    </section>
  );
}

export function ConnectionsScreen({
  state,
  connections,
  spaces,
  now,
  serverUrl = 'http://127.0.0.1:8787/mcp',
  createdConnection = null,
  creating = false,
  createError = null,
  onCreate,
  onCloseCreate,
  onCopy,
  onRetry,
  helpOpen: helpOpenProp,
  onHelpOpenChange,
  defaultCreateOpen = false,
}: ConnectionsScreenProps) {
  const [createOpen, setCreateOpen] = useState(defaultCreateOpen);
  const [helpOpen, setHelpOpen] = useHelpOpen(helpOpenProp, onHelpOpenChange);
  const open = createOpen || createdConnection !== null;
  const working = connections.filter((connection) => connection.revokedAt === null);
  const revoked = connections.filter((connection) => connection.revokedAt !== null);

  function close() {
    setCreateOpen(false);
    onCloseCreate();
  }

  const createButton = (
    <Button
      onClick={() => {
        setCreateOpen(true);
      }}
    >
      <PlusIcon />
      {m.connections.create}
    </Button>
  );

  return (
    <SettingsLayout
      section="connections"
      title={m.connections.title}
      description={m.connections.screenDescription}
      actions={
        <>
          <ConnectionHelp serverUrl={serverUrl} open={helpOpen} onOpenChange={setHelpOpen} onCopy={onCopy} />
          {state === 'ready' && connections.length > 0 ? createButton : null}
        </>
      }
      busy={state === 'loading'}
    >
      {state === 'loading' ? (
        <ul className="border-t border-border" aria-busy>
          {Array.from({ length: 3 }, (_, index) => (
            <li key={index} className="flex items-center gap-4 border-b border-border py-3">
              <Skeleton className="size-7" />
              <div className="flex flex-1 flex-col gap-1.5">
                <Skeleton className="h-4 w-40" />
                <Skeleton className="h-3.5 w-24" />
              </div>
              <Skeleton className="hidden h-8 w-64 sm:block" />
            </li>
          ))}
          <span className="sr-only">{m.connections.loadingList}</span>
        </ul>
      ) : null}

      {state === 'error' ? (
        <EmptyState
          kind="error"
          title={m.connections.listErrorTitle}
          description={m.connections.listErrorDescription}
          action={
            onRetry ? (
              <Button variant="outline" onClick={onRetry}>
                {m.common.tryAgain}
              </Button>
            ) : null
          }
        />
      ) : null}

      {state === 'ready' && connections.length === 0 ? (
        <EmptyState
          kind="empty"
          title={m.connections.emptyTitle}
          description={m.connections.emptyDescription}
          action={
            <>
              {createButton}
              <Button
                variant="outline"
                onClick={() => {
                  setHelpOpen(true);
                }}
              >
                {m.common.howItWorksQuestion}
              </Button>
            </>
          }
        />
      ) : null}

      {state === 'ready' && working.length > 0 ? <ConnectionGroup connections={working} now={now} /> : null}
      {state === 'ready' && revoked.length > 0 ? <ConnectionGroup title={m.connections.revokedGroup} connections={revoked} now={now} /> : null}

      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{createdConnection ? m.connections.createdTitle({ name: createdConnection.connection.name }) : m.connections.create}</DialogTitle>
            <DialogDescription>
              {createdConnection
                ? m.connections.createdDescription
                : m.connections.createDescription}
            </DialogDescription>
          </DialogHeader>
          {createdConnection ? (
            <ConnectionCreated created={createdConnection} serverUrl={serverUrl} onCopy={onCopy} onDone={close} />
          ) : (
            <ConnectionForm connection={null} spaces={spaces} submitting={creating} error={createError} onCancel={close} onSubmit={onCreate} />
          )}
        </DialogContent>
      </Dialog>
    </SettingsLayout>
  );
}
