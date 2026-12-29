import { cn } from 'cn';
import type { ComponentProps } from 'react';

import { STATUS_GROUP_LABEL, type CategoryColor, type Status, type StatusGroup } from '#lib/domain';

const GROUP_TEXT: Record<StatusGroup, string> = {
  'not-started': 'text-status-not-started',
  active: 'text-status-active',
  closed: 'text-status-closed',
};

const GROUP_TINT: Record<StatusGroup, string> = {
  'not-started': 'bg-status-not-started/12',
  active: 'bg-status-active/12',
  closed: 'bg-status-closed/14',
};

const COLOR_TEXT: Record<CategoryColor, string> = {
  gray: 'text-category-gray',
  brown: 'text-category-brown',
  orange: 'text-category-orange',
  yellow: 'text-category-yellow',
  green: 'text-category-green',
  teal: 'text-category-teal',
  blue: 'text-category-blue',
  purple: 'text-category-purple',
  pink: 'text-category-pink',
  red: 'text-category-red',
};

const COLOR_TINT: Record<CategoryColor, string> = {
  gray: 'bg-category-gray-subtle',
  brown: 'bg-category-brown-subtle',
  orange: 'bg-category-orange-subtle',
  yellow: 'bg-category-yellow-subtle',
  green: 'bg-category-green-subtle',
  teal: 'bg-category-teal-subtle',
  blue: 'bg-category-blue-subtle',
  purple: 'bg-category-purple-subtle',
  pink: 'bg-category-pink-subtle',
  red: 'bg-category-red-subtle',
};

function statusGlyphClass(group: StatusGroup, color?: CategoryColor): string {
  return color ? COLOR_TEXT[color] : GROUP_TEXT[group];
}

function statusColorTint(group: StatusGroup, color?: CategoryColor): string {
  return color ? COLOR_TINT[color] : GROUP_TINT[group];
}

function StatusGlyph({
  group,
  color,
  className,
  ...props
}: ComponentProps<'svg'> & { group: StatusGroup; color?: CategoryColor | undefined }) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden
      data-group={group}
      data-color={color}
      className={cn('size-4 shrink-0', statusGlyphClass(group, color), className)}
      {...props}
    >
      {group === 'closed' ? (
        <>
          <rect x="1.5" y="1.5" width="13" height="13" rx="3.5" className="fill-current" />
          <path
            d="M4.75 8.25 7 10.5l4.25-4.75"
            className="fill-none stroke-card"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      ) : (
        <>
          <rect
            x="2"
            y="2"
            width="12"
            height="12"
            rx="3.5"
            className="fill-none stroke-current"
            strokeWidth="1.5"
            strokeDasharray={group === 'not-started' ? '2.4 1.9' : undefined}
          />
          {group === 'active' ? <rect x="4.5" y="8" width="7" height="3.5" rx="1" className="fill-current" /> : null}
        </>
      )}
    </svg>
  );
}

type StatusBadgeVariant = 'pill' | 'inline';

interface StatusBadgeProps extends ComponentProps<'span'> {
  status: Status;
  /** pill: tinted background, for headers and the panel; inline: icon and name only. */
  variant?: StatusBadgeVariant;
  /** Shows only the icon, keeping the name for screen readers. */
  iconOnly?: boolean;
}

function StatusBadge({ status, variant = 'pill', iconOnly = false, className, ...props }: StatusBadgeProps) {
  return (
    <span
      data-slot="status-badge"
      data-group={status.group}
      data-color={status.color}
      title={iconOnly ? `${status.name} (${STATUS_GROUP_LABEL[status.group]})` : undefined}
      className={cn(
        'inline-flex max-w-full items-center gap-1.5 text-sm font-semibold whitespace-nowrap text-foreground',
        variant === 'pill' && !iconOnly && ['h-6 rounded-sm px-1.5', statusColorTint(status.group, status.color)],
        className,
      )}
      {...props}
    >
      <StatusGlyph group={status.group} color={status.color} />
      <span className={cn('truncate', iconOnly && 'sr-only')}>{status.name}</span>
    </span>
  );
}

export { StatusBadge, StatusGlyph, GROUP_TEXT as statusTextClass, GROUP_TINT as statusTintClass, statusGlyphClass, statusColorTint };
