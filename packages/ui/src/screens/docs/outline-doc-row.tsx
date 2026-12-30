import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { FileTextIcon } from 'lucide-react';

import { AppLink } from '#components/link';
import { ActorAvatar, actorLabel } from '#domain/actor-avatar';
import { DocPresence } from '#domain/doc-presence';
import { HighlightedText } from '#domain/highlighted-text';
import { SourceBadge } from '#domain/source-badge';
import { highlightMatches, matchedPassage } from '#lib/docs-outline';
import type { DocSummary } from '#lib/domain';
import { formatRelativeTime } from '#lib/format';
import { focusRing } from '#lib/styles';

export function EditedAt({ at, now, className }: { at: string; now: string; className?: string }) {
  return (
    <time dateTime={at} className={cn('shrink-0 text-xs whitespace-nowrap text-muted-foreground tabular-nums', className)}>
      {formatRelativeTime(at, now)}
    </time>
  );
}

function LastEdit({ doc, now }: { doc: DocSummary; now: string }) {
  if (doc.editors.length > 0) return <DocPresence editors={doc.editors} className="text-xs @2xl:w-71 @2xl:shrink-0" />;
  return (
    <span className="flex min-w-0 items-center gap-x-3 @2xl:w-71 @2xl:shrink-0">
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground @2xl:flex-1">
        <span className="sr-only">{m.docs.editedBy}</span>
        <span aria-hidden className="flex shrink-0">
          <ActorAvatar actor={doc.updatedBy} size="xs" withTooltip={false} />
        </span>
        <span className="truncate">{actorLabel(doc.updatedBy)}</span>
        {doc.updatedBy.kind === 'agent' ? <span className="font-semibold text-actor-agent">{m.shell.agent}</span> : null}
      </span>
      <EditedAt at={doc.updatedAt} now={now} className="@2xl:w-24 @2xl:text-right" />
    </span>
  );
}

export function OutlineDocRow({ doc, term, now }: { doc: DocSummary; term: string; now: string }) {
  const passage = matchedPassage(doc.excerpt, term);
  return (
    <li
      data-slot="doc-row"
      className="relative flex min-h-row items-start gap-1.5 border-b border-border py-1.5 pr-2 pl-1.5 transition-colors duration-fast hover:bg-accent/40"
    >
      <FileTextIcon aria-hidden className="mt-0.75 size-4 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 flex-col gap-x-4 gap-y-1 @2xl:flex-row @2xl:items-start">
        <div className="flex min-w-0 flex-col gap-0.5 @2xl:flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 @2xl:flex-nowrap">
            <AppLink
              to={{ kind: 'doc', docId: doc.id }}
              className={cn(
                'line-clamp-3 min-w-0 scroll-mt-14 rounded-xs text-base text-pretty break-words text-foreground after:absolute after:inset-0 hover:underline hover:decoration-border hover:underline-offset-4 @2xl:line-clamp-2',
                focusRing,
              )}
            >
              <HighlightedText parts={highlightMatches(doc.title, term)} />
            </AppLink>
            {doc.source ? <SourceBadge source={doc.source} className="relative max-w-40 shrink-0" /> : null}
          </div>
          {passage ? (
            <p className="line-clamp-2 text-sm text-muted-foreground">
              <HighlightedText parts={passage} />
            </p>
          ) : null}
        </div>
        <div className="flex min-w-0 @2xl:min-h-5.5 @2xl:items-center">
          <LastEdit doc={doc} now={now} />
        </div>
      </div>
    </li>
  );
}
