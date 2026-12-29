import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { useId, useRef, useState, type ReactNode, type RefObject, type SyntheticEvent } from 'react';

import { Button } from '#components/button';
import { Input } from '#components/input';
import { Label } from '#components/label';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '#components/popover';
import type { TaskPullRequestRow } from '#lib/domain';
import {
  PULL_REQUESTS_EMPTY,
  PULL_REQUESTS_TITLE,
  PULL_REQUEST_FIELD_HELP,
  PULL_REQUEST_FIELD_LABEL,
  PULL_REQUEST_FIELD_PLACEHOLDER,
} from '#lib/pull-requests';

import { PullRequestList } from './pull-request-list';

interface PullRequestPickerProps {
  items: TaskPullRequestRow[];
  /** Now (ISO), for "read 5 min ago". */
  now: string;
  /**
   * Links a pull request by the text typed (the link or `owner/repo#123`); with this function the popover gets the field. It
   * resolves to null when it worked (the field clears and keeps the focus, to link another) or to the reason it did not, shown
   * under the field, which keeps the text.
   */
  onLink?: ((text: string) => Promise<string | null>) | undefined;
  /** Unlinks a pull request (its id and its short name); without it the list has no button. */
  onUnlink?: ((id: string, label: string) => void) | undefined;
  /** Own trigger (receives asChild); the focus goes back to it when the popover closes. */
  children?: ReactNode;
  /** Element the popover aligns to, when it is not the trigger (the whole row). */
  anchorRef?: RefObject<HTMLElement | null>;
  /** Where the focus goes when it closes, when the trigger is not the one that opened it (the "+N" of a read-only row). */
  returnFocusRef?: RefObject<HTMLElement | null>;
  /**
   * A second element that opens and closes the popover (the "+N" of the row), controlled by the parent: a click on it while the popover is
   * open is not a "click outside" that closes and then reopens; the parent's own handler toggles it.
   */
  toggleRef?: RefObject<HTMLElement | null>;
  /** Controlled state, for a row that has more than one way to open it. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Open on mount (for stories). */
  defaultOpen?: boolean;
  align?: 'start' | 'center' | 'end';
}

function LinkField({ onLink, inputRef }: { onLink: (text: string) => Promise<string | null>; inputRef: RefObject<HTMLInputElement | null> }) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [linking, setLinking] = useState(false);
  const fieldId = useId();
  const messageId = useId();

  function submit(event: SyntheticEvent) {
    event.preventDefault();
    const value = text.trim();
    if (value === '' || linking) return;
    setLinking(true);
    setError(null);
    void onLink(value).then((reason) => {
      setLinking(false);
      if (reason === null) setText('');
      else setError(reason);
      inputRef.current?.focus();
    });
  }

  return (
    <form noValidate data-slot="pull-request-link-form" className="mb-3 flex flex-col gap-2" onSubmit={submit}>
      <div data-slot="form-field" data-invalid={error === null ? undefined : true} className="flex flex-col gap-1">
        <Label htmlFor={fieldId}>{PULL_REQUEST_FIELD_LABEL}</Label>
        <Input
          ref={inputRef}
          id={fieldId}
          type="text"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder={PULL_REQUEST_FIELD_PLACEHOLDER}
          value={text}
          aria-describedby={messageId}
          aria-invalid={error === null ? undefined : true}
          onChange={(event) => {
            setText(event.target.value);
          }}
        />
        <p id={messageId} className={cn('text-xs text-pretty', error === null ? 'text-muted-foreground' : 'text-destructive')}>
          {error === null ? PULL_REQUEST_FIELD_HELP : <span role="alert">{error}</span>}
        </p>
      </div>
      <div>
        <Button type="submit" size="sm" loading={linking} disabled={text.trim() === ''}>
          {m.github.linkSubmit}
        </Button>
      </div>
    </form>
  );
}

function PullRequestPicker({
  items,
  now,
  onLink,
  onUnlink,
  children,
  anchorRef,
  returnFocusRef,
  toggleRef,
  open: openProp,
  onOpenChange,
  defaultOpen = false,
  align = 'start',
}: PullRequestPickerProps) {
  const [openState, setOpenState] = useState(defaultOpen);
  const open = openProp ?? openState;
  const inputRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  function handleOpenChange(next: boolean) {
    setOpenState(next);
    onOpenChange?.(next);
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      {anchorRef ? <PopoverAnchor virtualRef={anchorRef} /> : null}
      {children === undefined ? null : <PopoverTrigger asChild>{children}</PopoverTrigger>}
      <PopoverContent
        ref={contentRef}
        align={align}
        aria-label={PULL_REQUESTS_TITLE}
        className="w-96 max-w-(--radix-popover-content-available-width)"
        onInteractOutside={(event) => {
          const target = event.target;
          if (target instanceof Node && toggleRef?.current?.contains(target)) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          const target = returnFocusRef?.current;
          if (!target) return;
          event.preventDefault();
          target.focus();
        }}
      >
        {onLink ? <LinkField onLink={onLink} inputRef={inputRef} /> : null}
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{PULL_REQUESTS_EMPTY}</p>
        ) : (
          <div className="max-h-72 overflow-y-auto">
            <PullRequestList
              items={items}
              now={now}
              onUnlink={
                onUnlink
                  ? (id, label) => {
                      onUnlink(id, label);
                      (inputRef.current ?? contentRef.current)?.focus();
                    }
                  : undefined
              }
            />
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

export { PullRequestPicker, type PullRequestPickerProps };
