import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { CheckIcon } from 'lucide-react';
import { useEffect, useState, type ComponentProps } from 'react';

import { Tooltip, TooltipContent, TooltipTrigger } from '#components/tooltip';
import { refChipLabel } from '#lib/markdown-refs';
import { focusRing } from '#lib/styles';

type RefChipSize = 'sm' | 'md';

const chipBase =
  'inline-flex shrink-0 items-center gap-1 rounded-xs bg-primary/8 font-mono font-semibold tracking-tight whitespace-nowrap text-primary tabular-nums';

const chipTitled = 'max-w-72 min-w-0 shrink';

const chipSize: Record<RefChipSize, string> = {
  sm: 'h-5 px-1 text-2xs',
  md: 'h-6 px-1.5 text-xs',
};

interface RefChipProps extends Omit<ComponentProps<'span'>, 'children' | 'onCopy' | 'title'> {
  /** Short ref, like TASK-123. */
  code: string;
  /** The item's title: the chip reads `DOC-12 · Title`, truncated, with the whole text in the element's `title`. */
  title?: string | undefined;
  size?: RefChipSize;
  /** When present, the chip becomes a button that copies the ref. */
  onCopy?: (code: string) => void;
}

function RefChip({ code, title, size = 'sm', onCopy, className, ...props }: RefChipProps) {
  const [copied, setCopied] = useState(false);
  const label = refChipLabel(code, title);
  const titled = label !== code;

  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => {
      setCopied(false);
    }, 1400);
    return () => {
      window.clearTimeout(timer);
    };
  }, [copied]);

  if (!onCopy) {
    return (
      <span
        data-slot="ref-chip"
        className={cn(chipBase, chipSize[size], titled && chipTitled, className)}
        {...(titled ? { title: label } : {})}
        {...props}
      >
        {titled ? <span className="truncate">{label}</span> : code}
      </span>
    );
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-slot="ref-chip"
          aria-label={m.shell.copyRef({ ref: code })}
          {...(titled ? { title: label } : {})}
          onClick={(event) => {
            event.stopPropagation();
            onCopy(code);
            setCopied(true);
          }}
          className={cn(
            chipBase,
            chipSize[size],
            titled && chipTitled,
            'cursor-pointer transition-colors duration-fast hover:bg-primary/14',
            focusRing,
            className,
          )}
        >
          {titled ? <span className="truncate">{label}</span> : code}
          {copied ? <CheckIcon aria-hidden className="size-3" /> : null}
        </button>
      </TooltipTrigger>
      <TooltipContent>{copied ? m.shell.refCopied : m.shell.copyReference}</TooltipContent>
    </Tooltip>
  );
}

export { RefChip, type RefChipProps };
