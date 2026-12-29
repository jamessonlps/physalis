import { cn } from 'cn';
import { XIcon } from 'lucide-react';
import { m } from '@physalis/i18n';

import type { Tag } from '#lib/domain';
import { focusRing } from '#lib/styles';

import { CategoryBadge } from './category-badge';

interface TagChipProps {
  tag: Tag;
  /** With this function, the tag gets an x that removes it from where it is. */
  onRemove?: (tag: Tag) => void;
  className?: string;
}

function TagChip({ tag, onRemove, className }: TagChipProps) {
  return (
    <CategoryBadge
      color={tag.color}
      data-slot="tag-chip"
      title={tag.name}
      className={cn(onRemove && 'pr-0.5', className)}
      trailing={
        onRemove ? (
          <button
            type="button"
            aria-label={m.organize.removeTag({ name: tag.name })}
            onClick={(event) => {
              event.stopPropagation();
              onRemove(tag);
            }}
            className={cn(
              'ml-0.5 flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-xs opacity-70 transition-opacity duration-fast hover:opacity-100',
              focusRing,
            )}
          >
            <XIcon aria-hidden className="size-3" />
          </button>
        ) : null
      }
    >
      {tag.name}
    </CategoryBadge>
  );
}

interface TagChipsProps {
  tags: Tag[];
  max?: number;
  className?: string;
}

function TagChips({ tags, max = 2, className }: TagChipsProps) {
  if (tags.length === 0) return null;
  const shown = tags.slice(0, max);
  const hidden = tags.slice(max);
  return (
    <span data-slot="tag-chips" className={cn('inline-flex min-w-0 items-center gap-1', className)}>
      {shown.map((tag) => (
        <TagChip key={tag.id} tag={tag} className="max-w-32" />
      ))}
      {hidden.length > 0 ? (
        <span
          className="text-xs font-semibold text-muted-foreground tabular-nums"
          title={hidden.map((tag) => tag.name).join(', ')}
        >
          +{hidden.length}
          <span className="sr-only">{m.organize.hiddenTags({ names: hidden.map((tag) => tag.name).join(', ') })}</span>
        </span>
      ) : null}
    </span>
  );
}

export { TagChip, TagChips, type TagChipProps, type TagChipsProps };
