import { cn } from 'cn';
import { MinusIcon, PlusIcon } from 'lucide-react';
import { useState, type ComponentProps } from 'react';

import { formatInteger } from '#lib/format';
import { fieldInvalid, focusRing } from '#lib/styles';

interface NumberInputProps
  extends Omit<ComponentProps<'input'>, 'value' | 'defaultValue' | 'onChange' | 'type' | 'min' | 'max' | 'step'> {
  /** null when empty. */
  value: number | null;
  onChange: (value: number | null) => void;
  min?: number;
  max?: number;
  step?: number;
  /** Unit after the number, such as "tasks" or "min". */
  suffix?: string;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function NumberInput({
  value,
  onChange,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
  step = 1,
  suffix,
  disabled,
  className,
  onBlur,
  onKeyDown,
  ...props
}: NumberInputProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? (value === null ? '' : formatInteger(value));

  function commit(text: string) {
    setDraft(null);
    const digits = text.replace(/\D/g, '');
    if (digits === '') {
      onChange(null);
      return;
    }
    onChange(clamp(Number(digits), min, max));
  }

  function nudge(direction: 1 | -1) {
    setDraft(null);
    onChange(clamp((value ?? min) + direction * step, min, max));
  }

  const stepButton = cn(
    'flex h-full w-7 shrink-0 cursor-pointer items-center justify-center text-muted-foreground',
    'transition-colors duration-fast hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent',
    focusRing,
  );

  return (
    <div
      data-slot="number-input"
      data-disabled={disabled === true || undefined}
      className={cn(
        'flex h-8 w-32 items-stretch overflow-hidden rounded-md border border-input bg-card shadow-xs',
        'transition duration-fast ease-standard focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/25',
        'has-aria-invalid:border-destructive has-aria-invalid:ring-3 has-aria-invalid:ring-destructive/20',
        'data-[disabled]:bg-muted data-[disabled]:opacity-60',
        className,
      )}
    >
      <button
        type="button"
        tabIndex={-1}
        aria-hidden
        disabled={disabled === true || (value !== null && value <= min)}
        className={cn(stepButton, 'border-r border-border')}
        onClick={() => {
          nudge(-1);
        }}
      >
        <MinusIcon className="size-3.5" />
      </button>
      <input
        type="text"
        inputMode="numeric"
        role="spinbutton"
        aria-valuemin={min}
        aria-valuemax={max === Number.MAX_SAFE_INTEGER ? undefined : max}
        aria-valuenow={value ?? undefined}
        disabled={disabled}
        value={shown}
        className={cn(
          'w-full min-w-0 bg-transparent px-1 text-center text-sm text-foreground tabular-nums outline-none',
          'placeholder:text-muted-foreground disabled:cursor-not-allowed',
          fieldInvalid,
          'aria-invalid:ring-0',
        )}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        onBlur={(event) => {
          if (draft !== null) commit(draft);
          onBlur?.(event);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            nudge(event.key === 'ArrowUp' ? 1 : -1);
          }
          if (event.key === 'Enter' && draft !== null) commit(draft);
          onKeyDown?.(event);
        }}
        {...props}
      />
      {suffix ? (
        <span aria-hidden className="flex items-center pr-2 text-xs text-muted-foreground">
          {suffix}
        </span>
      ) : null}
      <button
        type="button"
        tabIndex={-1}
        aria-hidden
        disabled={disabled === true || (value !== null && value >= max)}
        className={cn(stepButton, 'border-l border-border')}
        onClick={() => {
          nudge(1);
        }}
      >
        <PlusIcon className="size-3.5" />
      </button>
    </div>
  );
}

export { NumberInput, type NumberInputProps };
