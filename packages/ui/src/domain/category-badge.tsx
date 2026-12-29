import { cn } from 'cn';
import type { ComponentProps, ReactNode } from 'react';

import { CATEGORY_COLOR_LABEL, type CategoryColor } from '#lib/domain';

export const CATEGORY_SUBTLE_CLASS: Record<CategoryColor, string> = {
  gray: 'bg-category-gray-subtle text-category-gray-foreground',
  brown: 'bg-category-brown-subtle text-category-brown-foreground',
  orange: 'bg-category-orange-subtle text-category-orange-foreground',
  yellow: 'bg-category-yellow-subtle text-category-yellow-foreground',
  green: 'bg-category-green-subtle text-category-green-foreground',
  teal: 'bg-category-teal-subtle text-category-teal-foreground',
  blue: 'bg-category-blue-subtle text-category-blue-foreground',
  purple: 'bg-category-purple-subtle text-category-purple-foreground',
  pink: 'bg-category-pink-subtle text-category-pink-foreground',
  red: 'bg-category-red-subtle text-category-red-foreground',
};

export const CATEGORY_SOLID_CLASS: Record<CategoryColor, string> = {
  gray: 'bg-category-gray',
  brown: 'bg-category-brown',
  orange: 'bg-category-orange',
  yellow: 'bg-category-yellow',
  green: 'bg-category-green',
  teal: 'bg-category-teal',
  blue: 'bg-category-blue',
  purple: 'bg-category-purple',
  pink: 'bg-category-pink',
  red: 'bg-category-red',
};

interface CategoryBadgeProps extends ComponentProps<'span'> {
  /** Key of the categorical palette, as stored on the tag or option. */
  color: CategoryColor;
  /** After the text, outside the cut: the remove button of a tag, for example. */
  trailing?: ReactNode;
}

function CategoryBadge({ color, trailing, className, children, ...props }: CategoryBadgeProps) {
  return (
    <span
      data-slot="category-badge"
      data-color={color}
      className={cn(
        'inline-flex h-5 max-w-full min-w-0 shrink-0 items-center rounded-sm px-1.5 text-xs font-semibold whitespace-nowrap',
        CATEGORY_SUBTLE_CLASS[color],
        className,
      )}
      {...props}
    >
      <span className="truncate">{children}</span>
      {trailing}
    </span>
  );
}

function CategoryDot({ color, className, ...props }: Omit<ComponentProps<'span'>, 'children'> & { color: CategoryColor }) {
  return (
    <span
      data-slot="category-dot"
      data-color={color}
      role="img"
      aria-label={CATEGORY_COLOR_LABEL[color]}
      className={cn('inline-block size-2.5 shrink-0 rounded-full', CATEGORY_SOLID_CLASS[color], className)}
      {...props}
    />
  );
}

export { CategoryBadge, CategoryDot, type CategoryBadgeProps };
