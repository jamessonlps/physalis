import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { ClockIcon, Undo2Icon } from 'lucide-react';
import type { ComponentProps } from 'react';

import { Button } from '#components/button';
import { AppLink } from '#components/link';
import { RichMessage } from '#components/rich-message';
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/tooltip';
import type { AgentSession } from '#lib/domain';
import { formatDateTime, formatRelativeTime, formatTime } from '#lib/format';

import { ActorAvatar } from './actor-avatar';

function SessionStateBadge({ state }: { state: AgentSession['state'] }) {
  const open = state === 'open';
  return (
    <span
      data-slot="session-state"
      data-state={state}
      className={cn(
        'inline-flex h-5 items-center gap-1 rounded-xs px-1.5 text-xs font-semibold',
        open ? 'bg-actor-agent/12 text-actor-agent' : 'bg-secondary text-secondary-foreground',
      )}
    >
      <span aria-hidden className={cn('size-1.5 rounded-full', open ? 'bg-actor-agent' : 'bg-muted-foreground')} />
      {open ? m.connections.periodOpen : m.connections.periodClosed}
    </span>
  );
}

interface AgentSessionBannerProps extends ComponentProps<'section'> {
  session: AgentSession;
  /** Current instant (ISO), for the time of the last write. */
  now: string;
  /** The connection of the period: with it, "View period" leads to the period's page. */
  connectionId?: string | null;
  onUndoImport?: () => void;
  onDismiss?: () => void;
}

function AgentSessionBanner({ session, now, connectionId = null, onUndoImport, onDismiss, className, ...props }: AgentSessionBannerProps) {
  const open = session.state === 'open';

  return (
    <section
      data-slot="agent-session-banner"
      data-state={session.state}
      aria-label={m.connections.bannerLabel({ agent: session.agent.name })}
      className={cn(
        'flex flex-wrap items-center gap-x-5 gap-y-3 border-b border-actor-agent/25 bg-actor-agent/8 px-4 py-2.5',
        !open && 'bg-muted',
        className,
      )}
      {...props}
    >
      <div className="flex min-w-0 flex-1 basis-96 items-center gap-3">
        <ActorAvatar actor={session.agent} size="sm" />
        <div className="min-w-0 text-sm">
          <p className="line-clamp-2 text-pretty text-foreground">
            <RichMessage
              text={
                session.name === session.agent.name
                  ? open
                    ? m.connections.bannerWriting
                    : m.connections.bannerWrote
                  : open
                    ? m.connections.bannerWritingVia
                    : m.connections.bannerWroteVia
              }
              marks={{
                agent: () => <span className="font-bold">{session.agent.name}</span>,
                connection: () => <span className="font-semibold">{session.name}</span>,
              }}
            />
          </p>
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            <ClockIcon aria-hidden className="size-3" />
            {open ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span tabIndex={0} className="rounded-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/40">
                    {m.connections.bannerSince({ time: formatTime(session.startedAt), ago: formatRelativeTime(session.lastWriteAt, now) })}
                  </span>
                </TooltipTrigger>
                <TooltipContent>{m.connections.bannerClosesHelp}</TooltipContent>
              </Tooltip>
            ) : (
              <>{m.connections.bannerClosedAt({ date: formatDateTime(session.endedAt ?? session.lastWriteAt) })}</>
            )}
          </p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {connectionId === null ? null : (
          <Button asChild variant="ghost" size="sm">
            <AppLink to={{ kind: 'work-period', connectionId, periodId: session.id }}>{m.connections.viewPeriod}</AppLink>
          </Button>
        )}
        {onUndoImport ? (
          <Button variant="outline" size="sm" onClick={onUndoImport}>
            <Undo2Icon />
            {m.connections.undoPeriod}
          </Button>
        ) : null}
        {onDismiss ? (
          <Button variant="ghost" size="sm" onClick={onDismiss}>
            {m.common.hide}
          </Button>
        ) : null}
      </div>
    </section>
  );
}

export { AgentSessionBanner, SessionStateBadge, type AgentSessionBannerProps };
