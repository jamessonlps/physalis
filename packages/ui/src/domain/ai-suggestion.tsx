import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { CircleAlertIcon, RefreshCwIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import { Button } from '#components/button';
import { Skeleton } from '#components/skeleton';
import type { Actor } from '#lib/domain';
import { formatList } from '#lib/format';

import { ActorAvatar } from './actor-avatar';

const BRAIN: Actor = { id: 'brain', name: 'Brain', kind: 'agent' };

interface AiSuggestionProps {
  /** generating while it writes; ready with the preview in children; error when it failed. */
  state: 'generating' | 'ready' | 'error';
  /** Said after "Brain" while it writes: "is writing the description…". */
  generatingLabel: string;
  /** Said after "Brain" when the preview is ready: "suggested this description". */
  readyLabel: string;
  /** What Brain read to generate it, like "the title" and "3 subtasks"; the source is never hidden. */
  basis?: string[];
  /** Error: what did not work, what changed and what to do. */
  error?: string;
  /** Accept verb, repeated from the result: "Use description", "Create 3 subtasks", "Review in builder". */
  acceptLabel: string;
  /** Short notice next to the accept button, like "Replaces the current description.". */
  acceptNote?: string;
  acceptDisabled?: boolean;
  onAccept?: () => void;
  /** Asks for another version; without this function, the button does not appear. */
  onRegenerate?: () => void;
  /** Discards the preview, stops the generation or closes the error. */
  onDiscard: () => void;
  onRetry?: () => void;
  /** The preview: the text, the list or the filter summary. */
  children?: ReactNode;
  className?: string;
}

function AiSuggestion({
  state,
  generatingLabel,
  readyLabel,
  basis = [],
  error,
  acceptLabel,
  acceptNote,
  acceptDisabled = false,
  onAccept,
  onRegenerate,
  onDiscard,
  onRetry,
  children,
  className,
}: AiSuggestionProps) {
  if (state === 'error') {
    return (
      <div
        data-slot="ai-suggestion"
        data-state="error"
        role="alert"
        className={cn('flex gap-3 rounded-lg border border-destructive/40 bg-destructive/8 p-3 text-sm text-foreground', className)}
      >
        <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <p className="text-pretty">{error ?? m.chat.aiNoResponse}</p>
          <div className="flex flex-wrap gap-2">
            {onRetry ? (
              <Button size="sm" variant="outline" onClick={onRetry}>
                {m.common.tryAgain}
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" onClick={onDiscard}>
              {m.chat.aiDiscard}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const generating = state === 'generating';
  return (
    <section
      data-slot="ai-suggestion"
      data-state={state}
      aria-busy={generating || undefined}
      aria-label={`Brain ${generating ? generatingLabel : readyLabel}`}
      className={cn('flex flex-col gap-3 rounded-lg border border-actor-agent/40 bg-actor-agent/6 p-3', className)}
    >
      <header className="flex items-center gap-2">
        <ActorAvatar actor={BRAIN} size="xs" withTooltip={false} />
        <p className="min-w-0 flex-1 text-sm">
          <span className="font-bold">Brain</span>{' '}
          <span className="text-muted-foreground">{generating ? generatingLabel : readyLabel}</span>
        </p>
        {generating ? (
          <Button size="xs" variant="ghost" onClick={onDiscard}>
            {m.chat.aiStop}
          </Button>
        ) : null}
      </header>

      {generating ? (
        <div className="flex flex-col gap-2" aria-hidden>
          <Skeleton className="h-3.5 w-11/12" />
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-3/4" />
        </div>
      ) : (
        <div className="min-w-0 rounded-md bg-card px-3 py-2.5 text-card-foreground">{children}</div>
      )}

      {!generating ? (
        <footer className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {onAccept ? (
            <Button size="sm" disabled={acceptDisabled} onClick={onAccept}>
              {acceptLabel}
            </Button>
          ) : null}
          {onRegenerate ? (
            <Button size="sm" variant="outline" onClick={onRegenerate}>
              <RefreshCwIcon />
              {m.chat.aiRegenerate}
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={onDiscard}>
            {m.chat.aiDiscard}
          </Button>
          {acceptNote ? <p className="text-xs text-muted-foreground">{acceptNote}</p> : null}
          {basis.length > 0 ? (
            <p className="basis-full text-xs text-muted-foreground">{m.chat.aiBasis({ items: formatList(basis) })}</p>
          ) : null}
        </footer>
      ) : null}
    </section>
  );
}

export { AiSuggestion, BRAIN, type AiSuggestionProps };
