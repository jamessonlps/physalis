import { cn } from 'cn';
import { RadioGroup as RadioGroupPrimitive } from 'radix-ui';
import type { ComponentProps, ReactNode } from 'react';

import { fieldFocus, focusRing } from '#lib/styles';

function RadioGroup({ className, ...props }: ComponentProps<typeof RadioGroupPrimitive.Root>) {
  return <RadioGroupPrimitive.Root data-slot="radio-group" className={cn('grid gap-2', className)} {...props} />;
}

function RadioGroupItem({ className, ...props }: ComponentProps<typeof RadioGroupPrimitive.Item>) {
  return (
    <RadioGroupPrimitive.Item
      data-slot="radio-group-item"
      className={cn(
        'peer flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full border border-input bg-card shadow-xs',
        'transition-colors duration-fast ease-standard data-[state=checked]:border-primary',
        'disabled:cursor-not-allowed disabled:opacity-50',
        fieldFocus,
        className,
      )}
      {...props}
    >
      <RadioGroupPrimitive.Indicator data-slot="radio-group-indicator" className="size-2 rounded-full bg-primary" />
    </RadioGroupPrimitive.Item>
  );
}

interface RadioCardProps extends Omit<ComponentProps<typeof RadioGroupPrimitive.Item>, 'title'> {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
}

function RadioCard({ title, description, icon, className, ...props }: RadioCardProps) {
  return (
    <RadioGroupPrimitive.Item
      data-slot="radio-card"
      className={cn(
        'group/radio-card flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-3 text-left',
        'transition-colors duration-fast ease-standard hover:border-input hover:bg-accent/40',
        'data-[state=checked]:border-primary data-[state=checked]:bg-primary/6 data-[state=checked]:ring-1 data-[state=checked]:ring-primary/30',
        'disabled:cursor-not-allowed disabled:opacity-50',
        focusRing,
        className,
      )}
      {...props}
    >
      <span
        aria-hidden
        className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border border-input bg-card group-data-[state=checked]/radio-card:border-primary"
      >
        <span className="size-2 rounded-full bg-primary opacity-0 group-data-[state=checked]/radio-card:opacity-100" />
      </span>
      {icon ? <span className="flex shrink-0 text-muted-foreground group-data-[state=checked]/radio-card:text-primary">{icon}</span> : null}
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-semibold text-foreground">{title}</span>
        {description ? <span className="text-xs text-pretty text-muted-foreground">{description}</span> : null}
      </span>
    </RadioGroupPrimitive.Item>
  );
}

export { RadioCard, RadioGroup, RadioGroupItem, type RadioCardProps };
