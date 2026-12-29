import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { XIcon } from 'lucide-react';

import { Button } from '#components/button';
import type { ItemReferenceRow } from '#lib/domain';
import { isMentionOnly, MENTION_ONLY_HINT, MENTION_ONLY_NOTE, originMarks, unlinkIdOf, unlinkLabel } from '#lib/references';
import { focusRing } from '#lib/styles';

import { RefChip } from './ref-chip';
import { StatusBadge } from './status-badge';

interface ReferenceListProps {
  items: ItemReferenceRow[];
  /** Opens the task or the doc of a row, by its ref; without it the title is plain text. */
  onOpen?: ((ref: string) => void) | undefined;
  /** Removes the explicit link of a row (`linkId`, then the row's ref); only rows with `linked` get the button. */
  onUnlink?: ((linkId: string, ref: string) => void) | undefined;
  /** The origin marks of each row ("Linked", "Mentioned here", "Mentions this task"); the doc's panel leaves them out, its sections already say it. */
  marks?: boolean;
  /** What to say with no rows; the default is a short line. */
  empty?: string;
  /** The note about removing a mention, once, below the list; without a row that is only a mention it does not appear. */
  note?: boolean;
  className?: string;
}

function Row({
  item,
  marks,
  onOpen,
  onUnlink,
}: {
  item: ItemReferenceRow;
  marks: boolean;
  onOpen: ((ref: string) => void) | undefined;
  onUnlink: ((linkId: string, ref: string) => void) | undefined;
}) {
  const linkId = unlinkIdOf(item, onUnlink !== undefined);
  const mentionOnly = isMentionOnly(item);
  const markList = (className: string) => (
    <span className={className}>
      {originMarks(item.origins).map((mark) => (
        <span
          key={mark.origin}
          data-origin={mark.origin}
          title={mentionOnly ? MENTION_ONLY_HINT : undefined}
          className="rounded-xs bg-muted px-1.5 py-0.5 text-2xs font-semibold whitespace-nowrap text-muted-foreground"
        >
          {mark.label}
        </span>
      ))}
    </span>
  );
  return (
    <li data-slot="reference" data-kind={item.kind} className="flex min-h-11 items-center gap-2 border-b border-border py-1.5">
      <RefChip code={item.ref} />
      <span className="flex min-w-0 flex-1 flex-col">
        <button
          type="button"
          disabled={!onOpen}
          onClick={() => {
            onOpen?.(item.ref);
          }}
          className={cn(
            'min-w-0 cursor-pointer truncate rounded-xs text-left text-base hover:underline disabled:cursor-default disabled:no-underline',
            focusRing,
          )}
        >
          {item.title}
        </button>
        {item.location !== '' ? <span className="truncate text-xs text-muted-foreground">{item.location}</span> : null}
        {marks ? markList('mt-1 flex flex-wrap gap-1 @md:hidden') : null}
      </span>
      {marks ? markList('hidden shrink-0 flex-wrap justify-end gap-1 @md:flex') : null}
      {item.status ? <StatusBadge status={item.status} variant="inline" iconOnly className="shrink-0" /> : null}
      {linkId !== null && onUnlink ? (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={unlinkLabel(item.ref)}
          className="shrink-0 text-muted-foreground"
          onClick={() => {
            onUnlink(linkId, item.ref);
          }}
        >
          <XIcon />
        </Button>
      ) : null}
    </li>
  );
}

function ReferenceList({ items, onOpen, onUnlink, marks = true, note = false, empty = m.docs.referenceListEmpty, className }: ReferenceListProps) {
  if (items.length === 0) return <p data-slot="reference-list" className={cn('text-sm text-muted-foreground', className)}>{empty}</p>;
  return (
    <div data-slot="reference-list" className={cn('@container flex flex-col gap-2', className)}>
      <ul className="flex flex-col border-t border-border">
        {items.map((item) => (
          <Row key={`${item.kind}:${item.ref}`} item={item} marks={marks} onOpen={onOpen} onUnlink={onUnlink} />
        ))}
      </ul>
      {note && items.some(isMentionOnly) ? <p className="text-xs text-muted-foreground">{MENTION_ONLY_NOTE}</p> : null}
    </div>
  );
}

export { ReferenceList, type ReferenceListProps };
