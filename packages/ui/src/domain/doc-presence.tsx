import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { PenLineIcon } from 'lucide-react';

import { Avatar, AvatarFallback } from '#components/avatar';
import { RichMessage } from '#components/rich-message';
import { docPeersInOrder, docPeersSentence, type DocPeer } from '#lib/doc-block-editor';
import type { DocEditor } from '#lib/domain';
import { formatList, formatTime, initialsOf } from '#lib/format';
import { agentEditors, uniqueEditors } from '#lib/workspace';

import { ActorAvatar, actorLabel } from './actor-avatar';

function editorNames(editors: readonly DocEditor[]): string {
  return formatList(
    uniqueEditors(editors).map((editor) => (editor.actor.kind === 'agent' ? m.docs.agentName({ name: actorLabel(editor.actor) }) : actorLabel(editor.actor))),
  );
}

interface DocPresenceProps {
  /** Who is editing now; with nobody, the component does not appear. */
  editors: DocEditor[];
  className?: string;
}

function DocPresence({ editors, className }: DocPresenceProps) {
  const unique = uniqueEditors(editors);
  if (unique.length === 0) return null;
  return (
    <span data-slot="doc-presence" className={cn('inline-flex min-w-0 items-center gap-2 text-sm', className)}>
      <span className="flex shrink-0 -space-x-0.5" aria-hidden>
        {unique.map((editor) => (
          <ActorAvatar key={editor.actor.id} actor={editor.actor} size="xs" withTooltip={false} className="ring-2 ring-background" />
        ))}
      </span>
      <span className="min-w-0 truncate text-muted-foreground">
        <RichMessage
          text={m.docs.editing({ count: unique.length, youOnly: unique.length === 1 && unique[0]?.actor.isCurrentUser === true })}
          marks={{ names: () => <span className="font-semibold text-foreground">{editorNames(unique)}</span> }}
        />
      </span>
    </span>
  );
}

interface DocPeersProps {
  peers: readonly DocPeer[];
  className?: string;
}

function DocPeers({ peers, className }: DocPeersProps) {
  const sentence = docPeersSentence(peers);
  if (sentence === null) return null;
  return (
    <span data-slot="doc-peers" role="status" className={cn('inline-flex min-w-0 items-center gap-2 text-sm', className)}>
      <span className="flex shrink-0 -space-x-0.5" aria-hidden>
        {docPeersInOrder(peers).map((peer) => (
          <Avatar key={peer.id} size="xs" className="ring-2 ring-background">
            <AvatarFallback className="bg-actor-human/14 text-actor-human ring-1 ring-actor-human/25 ring-inset">
              {initialsOf(peer.name)}
            </AvatarFallback>
          </Avatar>
        ))}
      </span>
      <span className="min-w-0 truncate text-muted-foreground">{sentence}</span>
    </span>
  );
}

interface AgentEditingNoticeProps {
  editors: DocEditor[];
  className?: string;
}

function AgentEditingNotice({ editors, className }: AgentEditingNoticeProps) {
  const agents = agentEditors(editors);
  const first = agents[0];
  if (!first) return null;
  const names = formatList(agents.map((editor) => actorLabel(editor.actor)));
  return (
    <div
      data-slot="agent-editing-notice"
      role="status"
      className={cn(
        'flex items-start gap-3 rounded-lg border border-actor-agent/40 bg-actor-agent/8 px-3 py-2.5 text-sm text-foreground',
        className,
      )}
    >
      <PenLineIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-actor-agent" />
      <p className="min-w-0 text-pretty">
        <RichMessage
          text={m.docs.agentWriting({ count: agents.length, time: formatTime(first.since) })}
          marks={{ strong: (children) => <span className="font-bold">{children}</span>, names: () => names }}
        />
      </p>
    </div>
  );
}

export { AgentEditingNotice, DocPeers, DocPresence, type AgentEditingNoticeProps, type DocPeersProps, type DocPresenceProps };
