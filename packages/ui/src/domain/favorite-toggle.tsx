import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { StarIcon } from 'lucide-react';
import type { ComponentProps } from 'react';

import { Button } from '#components/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/tooltip';

interface FavoriteToggleProps extends Omit<ComponentProps<typeof Button>, 'onChange' | 'children' | 'size' | 'variant'> {
  favorite: boolean;
  onChange: (favorite: boolean) => void;
  /** What is favorited, for the accessible name: "this list", "TASK-118". */
  subject?: string;
}

function FavoriteToggle({ favorite, onChange, subject = m.tasks.thisItem, className, ...props }: FavoriteToggleProps) {
  const label = favorite ? m.tasks.removeSubjectFromFavorites({ subject }) : m.tasks.addSubjectToFavorites({ subject });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          data-slot="favorite-toggle"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          aria-pressed={favorite}
          onClick={() => {
            onChange(!favorite);
          }}
          className={cn(favorite ? 'text-warning hover:text-warning' : 'text-muted-foreground', className)}
          {...props}
        >
          <StarIcon className={cn(favorite && 'fill-current')} />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{favorite ? m.tasks.removeFromFavorites : m.tasks.addToFavorites}</TooltipContent>
    </Tooltip>
  );
}

export { FavoriteToggle, type FavoriteToggleProps };
