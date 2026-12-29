import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { GemIcon } from 'lucide-react';
import type { ComponentProps } from 'react';

import { RichMessage } from '#components/rich-message';
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/tooltip';
import type { ItemSource } from '#lib/domain';
import { formatDateTime } from '#lib/format';

interface SourceBadgeProps extends Omit<ComponentProps<'span'>, 'children'> {
  source: ItemSource;
  /** Chip shows the note's name; path, one line with the whole path (import lists); full, the vault and the path (metadata). */
  variant?: 'chip' | 'path' | 'full';
}

function fileOf(path: string): string {
  return path.split('/').pop() ?? path;
}

function SourceBadge({ source, variant = 'chip', className, ...props }: SourceBadgeProps) {
  const label = m.imports.importedAria({ vault: source.vault, path: source.path, date: formatDateTime(source.importedAt) });
  if (variant === 'path') {
    return (
      <span data-slot="source-badge" className={cn('flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground', className)} {...props}>
        <GemIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="sr-only">{m.imports.originLabel}</span>
        <span className="min-w-0 truncate font-mono" title={`${source.vault}/${source.path}`}>
          {source.path}
        </span>
      </span>
    );
  }
  if (variant === 'full') {
    return (
      <span data-slot="source-badge" className={cn('flex min-w-0 items-start gap-2 text-sm', className)} {...props}>
        <GemIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span className="flex min-w-0 flex-col">
          <span className="text-muted-foreground">
            <RichMessage
              text={m.imports.vaultLabel}
              marks={{ vault: () => <span className="font-semibold text-foreground">{source.vault}</span> }}
            />
          </span>
          <span className="font-mono text-xs text-foreground">
            {source.path.split('/').map((part, index, parts) => (
              <span key={`${String(index)}-${part}`}>
                {part}
                {index < parts.length - 1 ? (
                  <>
                    /<wbr />
                  </>
                ) : null}
              </span>
            ))}
          </span>
        </span>
      </span>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-slot="source-badge"
          aria-label={label}
          tabIndex={0}
          className={cn(
            'inline-flex h-5 max-w-full min-w-0 items-center gap-1 rounded-xs bg-secondary px-1 text-2xs font-semibold text-secondary-foreground',
            'outline-none focus-visible:ring-3 focus-visible:ring-ring/40',
            className,
          )}
          {...props}
        >
          <GemIcon aria-hidden className="size-3 shrink-0" />
          <span className="truncate">{fileOf(source.path)}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-chat">
        <span className="block font-mono break-all">{source.path}</span>
        <span className="block">{m.imports.vaultImported({ vault: source.vault, date: formatDateTime(source.importedAt) })}</span>
      </TooltipContent>
    </Tooltip>
  );
}

export { SourceBadge, type SourceBadgeProps };
