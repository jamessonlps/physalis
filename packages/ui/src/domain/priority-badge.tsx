import { cn } from 'cn';
import type { ComponentProps } from 'react';

import { PRIORITY_LABEL, type Priority } from '#lib/domain';

const PRIORITY_TEXT: Record<Priority, string> = {
  urgent: 'text-priority-urgent',
  high: 'text-priority-high',
  normal: 'text-priority-normal',
  none: 'text-priority-none',
};

const FILLED_BARS: Record<Priority, number> = { urgent: 3, high: 2, normal: 1, none: 0 };

const BARS = [
  { x: 2, y: 9, height: 5 },
  { x: 6.5, y: 5.5, height: 8.5 },
  { x: 11, y: 2, height: 12 },
];

function PriorityGlyph({
  priority,
  className,
  ...props
}: ComponentProps<'svg'> & { priority: Priority }) {
  const filled = FILLED_BARS[priority];
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden
      data-priority={priority}
      className={cn('size-4 shrink-0', PRIORITY_TEXT[priority], className)}
      {...props}
    >
      {BARS.map((bar, index) => (
        <rect
          key={bar.x}
          x={bar.x}
          y={bar.y}
          width="3"
          height={bar.height}
          rx="1"
          className={cn(
            'fill-current',
            index >= filled && 'opacity-30',
            priority === 'none' && 'opacity-60',
          )}
        />
      ))}
    </svg>
  );
}

interface PriorityBadgeProps extends ComponentProps<'span'> {
  priority: Priority;
  iconOnly?: boolean;
}

function PriorityBadge({ priority, iconOnly = false, className, ...props }: PriorityBadgeProps) {
  return (
    <span
      data-slot="priority-badge"
      data-priority={priority}
      title={iconOnly ? PRIORITY_LABEL[priority] : undefined}
      className={cn(
        'inline-flex items-center gap-1.5 text-sm whitespace-nowrap',
        priority === 'none' ? 'text-muted-foreground' : 'font-semibold text-foreground',
        className,
      )}
      {...props}
    >
      <PriorityGlyph priority={priority} />
      <span className={cn(iconOnly && 'sr-only')}>{PRIORITY_LABEL[priority]}</span>
    </span>
  );
}

export { PriorityBadge, PriorityGlyph };
