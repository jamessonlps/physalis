import { m } from '@physalis/i18n';
import { cn } from 'cn';
import type { ComponentProps } from 'react';

import { Avatar, AvatarFallback, type AvatarSize } from '#components/avatar';
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/tooltip';
import type { Actor } from '#lib/domain';
import { initialsOf } from '#lib/format';

function actorLabel(actor: Actor): string {
  if (actor.isCurrentUser === true) return m.common.you;
  return actor.name;
}

function actorDescription(actor: Actor): string {
  if (actor.kind === 'agent') return m.shell.agentName({ name: actor.name });
  return actor.isCurrentUser === true ? m.shell.yourName({ name: actor.name }) : actor.name;
}

interface ActorAvatarProps extends Omit<ComponentProps<typeof Avatar>, 'shape' | 'size'> {
  actor: Actor;
  size?: AvatarSize;
  /** Shows the name next to the avatar. */
  showName?: boolean;
  /** Turns off the name tooltip, useful when the name is already visible. */
  withTooltip?: boolean;
}

function ActorAvatar({
  actor,
  size = 'sm',
  showName = false,
  withTooltip = true,
  className,
  ...props
}: ActorAvatarProps) {
  const isAgent = actor.kind === 'agent';
  const avatar = (
    <Avatar
      size={size}
      shape={isAgent ? 'tile' : 'circle'}
      data-actor={actor.kind}
      aria-label={showName ? undefined : actorDescription(actor)}
      role={showName ? undefined : 'img'}
      className={className}
      {...props}
    >
      <AvatarFallback
        className={cn(
          isAgent
            ? 'bg-actor-agent text-background'
            : 'bg-actor-human/14 text-actor-human ring-1 ring-actor-human/25 ring-inset',
        )}
      >
        {initialsOf(actor.name)}
      </AvatarFallback>
    </Avatar>
  );

  const content = showName ? (
    <span data-slot="actor-avatar" className="inline-flex min-w-0 items-center gap-1.5">
      {avatar}
      <span className="truncate text-sm text-foreground">{actorLabel(actor)}</span>
      {isAgent ? <span className="text-xs font-semibold text-actor-agent">{m.shell.agent}</span> : null}
    </span>
  ) : (
    avatar
  );

  if (!withTooltip || showName) return content;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{content}</TooltipTrigger>
      <TooltipContent>{actorDescription(actor)}</TooltipContent>
    </Tooltip>
  );
}

export { ActorAvatar, actorLabel, actorDescription };
