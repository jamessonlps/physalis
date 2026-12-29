import { cn } from 'cn';
import { Slot } from 'radix-ui';
import { useId, type ReactElement, type ReactNode } from 'react';

import { Label } from '#components/label';

interface FormFieldProps {
  label: ReactNode;
  /** How to fill it in, below the field. Hidden when there is an error. */
  help?: ReactNode;
  /** What is wrong and how to fix it; marks the field as invalid. */
  error?: ReactNode;
  /** Hides the label on screen and keeps it for screen readers. */
  hideLabel?: boolean;
  /** A single field (Input, Textarea, SelectTrigger...); it receives id, aria-describedby and aria-invalid. */
  children: ReactElement;
  className?: string;
}

function FormField({ label, help, error, hideLabel = false, children, className }: FormFieldProps) {
  const id = useId();
  const messageId = useId();
  const message = error ?? help;
  return (
    <div data-slot="form-field" data-invalid={error ? true : undefined} className={cn('flex flex-col gap-1', className)}>
      <Label htmlFor={id} className={cn(hideLabel && 'sr-only')}>
        {label}
      </Label>
      <Slot.Root id={id} aria-describedby={message ? messageId : undefined} aria-invalid={error ? true : undefined}>
        {children}
      </Slot.Root>
      {message ? (
        <p id={messageId} className={cn('text-xs text-pretty', error ? 'text-destructive' : 'text-muted-foreground')}>
          {message}
        </p>
      ) : null}
    </div>
  );
}

export { FormField, type FormFieldProps };
