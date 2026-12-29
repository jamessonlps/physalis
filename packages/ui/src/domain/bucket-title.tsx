import { m } from '@physalis/i18n';
import { cn } from 'cn';
import type { ComponentProps } from 'react';

import { PRIORITY_LABEL, type BucketMark } from '#lib/domain';

import { ActorAvatar } from './actor-avatar';
import { CategoryDot } from './category-badge';
import { PriorityGlyph } from './priority-badge';
import { StatusGlyph } from './status-badge';
import { TaskTypeIcon } from './task-fields';

function BucketGlyph({ mark }: { mark: BucketMark }) {
  switch (mark.kind) {
    case 'status':
      return <StatusGlyph group={mark.group} />;
    case 'priority':
      return <PriorityGlyph priority={mark.priority} />;
    case 'type':
      return <TaskTypeIcon type={mark.type} />;
    case 'actor':
      return mark.actor ? (
        <ActorAvatar actor={mark.actor} size="xs" withTooltip={false} />
      ) : (
        <span aria-hidden className="size-4 shrink-0 rounded-full border border-dashed border-input" />
      );
    case 'category':
      return mark.color ? (
        <CategoryDot color={mark.color} />
      ) : (
        <span aria-hidden className="size-2.5 shrink-0 rounded-full border border-dashed border-input" />
      );
    case 'none':
      return null;
  }
}

function BucketTitle({
  label,
  mark,
  className,
  ...props
}: Omit<ComponentProps<'span'>, 'children'> & { label: string; mark: BucketMark }) {
  return (
    <span data-slot="bucket-title" className={cn('inline-flex min-w-0 items-center gap-2', className)} {...props}>
      <BucketGlyph mark={mark} />
      <span className="truncate">{label}</span>
    </span>
  );
}

function bucketAccessibleName(label: string, mark: BucketMark): string {
  return mark.kind === 'priority' ? m.lists.priorityName({ priority: PRIORITY_LABEL[mark.priority] }) : label;
}

export { BucketGlyph, BucketTitle, bucketAccessibleName };
