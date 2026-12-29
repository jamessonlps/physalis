import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { LockIcon } from 'lucide-react';
import type { ComponentProps } from 'react';

import { RichMessage } from '#components/rich-message';

interface BlockedMarkProps extends Omit<ComponentProps<'span'>, 'children'> {
  /** How many open tasks block this one. */
  count: number;
  /** Chip on the row, the card and the panel; icon only with the padlock, when the word does not fit. */
  variant?: 'chip' | 'icon';
}

function BlockedMark({ count, variant = 'chip', className, ...props }: BlockedMarkProps) {
  if (count <= 0) return null;
  const description = m.shell.blockedBy({ count });
  return (
    <span
      data-slot="blocked-mark"
      title={description}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-xs bg-warning/22 text-2xs font-semibold whitespace-nowrap text-foreground',
        variant === 'chip' ? 'h-5 px-1' : 'size-5 justify-center',
        className,
      )}
      {...props}
    >
      <LockIcon aria-hidden className="size-3 text-warning" />
      {variant === 'chip' ? (
        <RichMessage text={m.shell.blockedChip({ count })} marks={{ rest: (children) => <span className="sr-only">{children}</span> }} />
      ) : (
        <span className="sr-only">{description}</span>
      )}
    </span>
  );
}

export { BlockedMark, type BlockedMarkProps };
