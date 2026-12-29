import { cn } from 'cn';
import { RadioGroup as RadioGroupPrimitive } from 'radix-ui';
import { m } from '@physalis/i18n';

import { CATEGORY_COLOR_LABEL, CATEGORY_COLORS, type CategoryColor } from '#lib/domain';
import { focusRing } from '#lib/styles';

import { CATEGORY_SOLID_CLASS } from './category-badge';

interface CategoryColorPickerProps {
  value: CategoryColor;
  onChange: (color: CategoryColor) => void;
  /** Group name for screen readers. */
  label?: string;
  disabled?: boolean;
  className?: string;
}

function CategoryColorPicker({ value, onChange, label = m.organize.color, disabled = false, className }: CategoryColorPickerProps) {
  return (
    <RadioGroupPrimitive.Root
      data-slot="category-color-picker"
      aria-label={label}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        const color = CATEGORY_COLORS.find((item) => item === next);
        if (color) onChange(color);
      }}
      className={cn('flex flex-wrap gap-2', className)}
    >
      {CATEGORY_COLORS.map((color) => (
        <RadioGroupPrimitive.Item
          key={color}
          value={color}
          aria-label={CATEGORY_COLOR_LABEL[color]}
          title={CATEGORY_COLOR_LABEL[color]}
          className={cn(
            'size-5 cursor-pointer rounded-full transition-shadow duration-fast ease-standard disabled:cursor-not-allowed disabled:opacity-50',
            CATEGORY_SOLID_CLASS[color],
            'data-[state=checked]:ring-2 data-[state=checked]:ring-foreground data-[state=checked]:ring-offset-2 data-[state=checked]:ring-offset-popover',
            focusRing,
          )}
        />
      ))}
    </RadioGroupPrimitive.Root>
  );
}

export { CategoryColorPicker, type CategoryColorPickerProps };
