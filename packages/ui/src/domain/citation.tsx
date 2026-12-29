import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { ExternalLinkIcon, FileTextIcon, NotebookTextIcon, PaperclipIcon, SquareCheckBigIcon, type LucideIcon } from 'lucide-react';
import { useState } from 'react';

import { Button } from '#components/button';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover';
import { CITATION_KIND_LABEL, citationOpenAction, citationOpenLabel, type ChatCitation, type CitationKind } from '#lib/chat';
import { focusRing } from '#lib/styles';

import { RefChip } from './ref-chip';

const KIND_ICON: Record<CitationKind, LucideIcon> = {
  task: SquareCheckBigIcon,
  doc: FileTextIcon,
  file: PaperclipIcon,
  note: NotebookTextIcon,
};

interface CitationProps {
  citation: ChatCitation;
  /** marker: the [1] inside the text; source: the line in the sources list. */
  variant?: 'marker' | 'source';
  /**
   * Opens the cited task or doc; without this function, the popover has no button. The cited file opens through the
   * citation's `downloadUrl` (a link to the content), without this function; without an address, it has no button.
   */
  onOpen?: (citation: ChatCitation) => void;
  /** Popover open on mount (for stories). */
  defaultOpen?: boolean;
}

function CitationCard({ citation, onOpen }: { citation: ChatCitation; onOpen?: (citation: ChatCitation) => void }) {
  const Icon = KIND_ICON[citation.kind];
  const action = citationOpenAction(citation, onOpen !== undefined);
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Icon aria-hidden className="size-4 shrink-0" />
        {citation.kind === 'task' ? (
          <RefChip code={citation.ref} />
        ) : (
          <span className="font-mono font-semibold text-foreground">{citation.ref}</span>
        )}
        <span className="tabular-nums">{m.chat.revision({ revision: String(citation.revision) })}</span>
        <span className="ml-auto">{CITATION_KIND_LABEL[citation.kind]}</span>
      </div>
      <p className="text-sm leading-snug font-semibold text-balance text-foreground">{citation.title}</p>
      <blockquote className="max-h-40 overflow-y-auto border-l-2 border-primary/40 pl-3 text-sm leading-relaxed text-foreground">
        {citation.excerpt}
      </blockquote>
      {citation.where ? <p className="text-xs text-muted-foreground">{citation.where}</p> : null}
      {action === 'link' ? (
        <Button size="sm" variant="outline" className="self-start" asChild>
          <a href={citation.downloadUrl} target="_blank" rel="noopener">
            <ExternalLinkIcon />
            {citationOpenLabel(citation)}
          </a>
        </Button>
      ) : action === 'button' && onOpen ? (
        <Button
          size="sm"
          variant="outline"
          className="self-start"
          onClick={() => {
            onOpen(citation);
          }}
        >
          <ExternalLinkIcon />
          {citationOpenLabel(citation)}
        </Button>
      ) : null}
    </div>
  );
}

function Citation({ citation, variant = 'marker', onOpen, defaultOpen = false }: CitationProps) {
  const [open, setOpen] = useState(defaultOpen);
  const label = m.chat.citationLabel({ n: String(citation.n), ref: citation.ref, revision: String(citation.revision) });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {variant === 'marker' ? (
          <button
            type="button"
            data-slot="citation"
            aria-label={label}
            className={cn(
              'ml-0.5 inline-flex h-4 min-w-4 cursor-pointer items-center justify-center rounded-xs bg-primary/10 px-1 align-baseline font-mono text-2xs font-semibold text-primary tabular-nums transition-colors duration-fast hover:bg-primary/20',
              open && 'bg-primary text-primary-foreground hover:bg-primary',
              focusRing,
            )}
          >
            {citation.n}
          </button>
        ) : (
          <button
            type="button"
            data-slot="citation"
            aria-label={label}
            className={cn(
              'flex min-h-7 max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-card px-1.5 text-left text-xs transition-colors duration-fast hover:bg-accent',
              open && 'border-primary/50 bg-accent',
              focusRing,
            )}
          >
            <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-xs bg-primary/10 px-1 font-mono text-2xs font-semibold text-primary tabular-nums">
              {citation.n}
            </span>
            {citation.kind === 'task' ? null : (
              <span className="shrink-0 text-muted-foreground">{CITATION_KIND_LABEL[citation.kind]}</span>
            )}
            <span className={cn('shrink-0 font-semibold text-foreground', citation.kind === 'task' && 'font-mono')}>{citation.ref}</span>
            <span className="min-w-0 truncate text-muted-foreground">{citation.title}</span>
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80">
        <CitationCard
          citation={citation}
          {...(onOpen
            ? {
                onOpen: (item: ChatCitation) => {
                  setOpen(false);
                  onOpen(item);
                },
              }
            : {})}
        />
      </PopoverContent>
    </Popover>
  );
}

interface CitationSourcesProps {
  citations: ChatCitation[];
  onOpen?: (citation: ChatCitation) => void;
  className?: string;
}

function CitationSources({ citations, onOpen, className }: CitationSourcesProps) {
  if (citations.length === 0) return null;
  const sorted = [...citations].sort((a, b) => a.n - b.n);
  return (
    <section data-slot="citation-sources" aria-label={m.chat.sources} className={cn('flex flex-col gap-1.5', className)}>
      <h4 className="text-xs font-semibold text-muted-foreground">
        {m.chat.sourceCount({ count: citations.length })}
      </h4>
      <ul className="flex flex-wrap gap-1.5">
        {sorted.map((citation) => (
          <li key={citation.n} className="min-w-0 max-w-full">
            <Citation citation={citation} variant="source" {...(onOpen ? { onOpen } : {})} />
          </li>
        ))}
      </ul>
    </section>
  );
}

export { Citation, CitationCard, CitationSources, type CitationProps, type CitationSourcesProps };
