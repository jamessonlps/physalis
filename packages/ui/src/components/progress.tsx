import { cn } from 'cn';
import { Progress as ProgressPrimitive } from 'radix-ui';
import type { ComponentProps } from 'react';

type ProgressTone = 'default' | 'agent' | 'warning' | 'danger';

const INDICATOR: Record<ProgressTone, string> = {
  default: 'bg-primary',
  agent: 'bg-actor-agent',
  warning: 'bg-warning',
  danger: 'bg-destructive',
};

const TRACK: Record<ProgressTone, string> = {
  default: 'bg-primary/12',
  agent: 'bg-actor-agent/15',
  warning: 'bg-warning/20',
  danger: 'bg-destructive/15',
};

interface ProgressProps extends Omit<ComponentProps<typeof ProgressPrimitive.Root>, 'value' | 'max'> {
  value: number;
  max?: number;
  /** agent for session quotas; warning and danger when it passes 80% or runs out. */
  tone?: ProgressTone;
}

function Progress({ value, max = 100, tone = 'default', className, ...props }: ProgressProps) {
  const ratio = max <= 0 ? 1 : Math.min(1, Math.max(0, value / max));
  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      data-tone={tone}
      value={Math.min(value, max)}
      max={max}
      className={cn('relative h-1.5 w-full overflow-hidden rounded-full', TRACK[tone], className)}
      {...props}
    >
      <ProgressPrimitive.Indicator
        data-slot="progress-indicator"
        className={cn('h-full w-full rounded-full transition-transform duration-base ease-standard', INDICATOR[tone])}
        style={{ transform: `translateX(-${String(100 - ratio * 100)}%)` }}
      />
    </ProgressPrimitive.Root>
  );
}

export { Progress, type ProgressProps, type ProgressTone };
