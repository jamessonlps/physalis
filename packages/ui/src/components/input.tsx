import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { EyeIcon, EyeOffIcon } from 'lucide-react';
import { useState, type ComponentProps } from 'react';

import { fieldFocus, fieldInvalid, focusRing } from '#lib/styles';

function Input({ className, type = 'text', ...props }: ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        'h-8 w-full min-w-0 rounded-md border border-input bg-card px-2.5 text-sm text-foreground shadow-xs',
        'transition duration-fast ease-standard',
        'placeholder:text-muted-foreground selection:bg-primary/20',
        'file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-semibold file:text-foreground',
        'disabled:cursor-not-allowed disabled:bg-muted disabled:opacity-60',
        fieldFocus,
        fieldInvalid,
        className,
      )}
      {...props}
    />
  );
}

export { Input };

function PasswordInput({ className, ...props }: Omit<ComponentProps<'input'>, 'type'>) {
  const [visible, setVisible] = useState(false);
  return (
    <div data-slot="password-input" className="relative">
      <Input type={visible ? 'text' : 'password'} className={cn('pr-9', className)} {...props} />
      <button
        type="button"
        aria-label={visible ? m.shell.hidePassword : m.shell.showPassword}
        aria-pressed={visible}
        onClick={() => {
          setVisible((current) => !current);
        }}
        className={cn(
          'absolute top-1 right-1 flex size-6 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors duration-fast hover:bg-accent hover:text-foreground',
          focusRing,
        )}
      >
        {visible ? <EyeOffIcon aria-hidden className="size-4" /> : <EyeIcon aria-hidden className="size-4" />}
      </button>
    </div>
  );
}

export { PasswordInput };
