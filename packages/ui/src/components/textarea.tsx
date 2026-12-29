import { cn } from 'cn';
import type { ComponentProps } from 'react';

import { fieldFocus, fieldInvalid } from '#lib/styles';

function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'flex field-sizing-content min-h-20 w-full rounded-md border border-input bg-card px-2.5 py-2 text-sm leading-relaxed text-foreground shadow-xs',
        'transition duration-fast ease-standard',
        'placeholder:text-muted-foreground',
        'disabled:cursor-not-allowed disabled:bg-muted disabled:opacity-60',
        fieldFocus,
        fieldInvalid,
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
