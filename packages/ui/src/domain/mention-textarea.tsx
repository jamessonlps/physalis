import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { LoaderCircleIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ComponentProps, type KeyboardEvent, type Ref } from 'react';

import { Button } from '#components/button';
import { Textarea } from '#components/textarea';
import {
  applyMention,
  mentionTrigger,
  moveActive,
  MENTION_DOCS_LABEL,
  MENTION_EMPTY_TEXT,
  MENTION_ERROR_TEXT,
  MENTION_LOADING_TEXT,
  MENTION_RETRY_LABEL,
  MENTION_TASKS_LABEL,
  orderedMentionOptions,
} from '#lib/mention';
import type { MentionOption } from '#lib/model/references';

import { RefChip } from './ref-chip';

interface MentionSearch {
  options: MentionOption[];
  loading?: boolean;
  error?: boolean;
  onRetry?: () => void;
  onQueryChange: (query: string | null) => void;
}

interface MentionTextareaProps extends Omit<ComponentProps<typeof Textarea>, 'value' | 'onChange' | 'ref'> {
  value: string;
  onValueChange: (value: string) => void;
  /** Without the group the `@` does nothing and the field is the plain Textarea. */
  mentions?: MentionSearch | undefined;
  /** The option the person chose, so the owner keeps its title for the chip in the preview. */
  onChoose?: ((option: MentionOption) => void) | undefined;
  /** Caret on mount, in characters (for stories that open the list). */
  defaultCaret?: number;
  /** The textarea element, for the owner that also moves the caret (the comment composer's `#`). */
  textareaRef?: Ref<HTMLTextAreaElement>;
  /** The caret moved (typing or selecting), in characters. */
  onCaretChange?: ((caret: number) => void) | undefined;
}

function MentionTextarea({
  value,
  onValueChange,
  mentions,
  onChoose,
  defaultCaret,
  textareaRef,
  onCaretChange,
  onKeyDown,
  onSelect,
  className,
  'aria-controls': ownControls,
  'aria-activedescendant': ownActive,
  ...props
}: MentionTextareaProps) {
  const [caret, setCaret] = useState(defaultCaret ?? value.length);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const areaRef = useRef<HTMLTextAreaElement | null>(null);
  const listId = useId();
  const reportRef = useRef(mentions?.onQueryChange);
  useEffect(() => {
    reportRef.current = mentions?.onQueryChange;
  });

  const trigger = mentions === undefined || dismissed ? null : mentionTrigger(value, caret);
  const options = mentions && trigger ? orderedMentionOptions(mentions.options) : [];
  const open = trigger !== null;
  const loading = mentions?.loading ?? false;
  const failed = mentions?.error ?? false;
  const query = trigger === null ? null : trigger.query;

  useEffect(() => {
    reportRef.current?.(query);
  }, [query]);

  function choose(option: MentionOption) {
    if (!trigger) return;
    const next = applyMention(value, trigger, caret, option.ref);
    onValueChange(next.text);
    setCaret(next.caret);
    setActive(0);
    onChoose?.(option);
    window.requestAnimationFrame(() => {
      areaRef.current?.focus();
      areaRef.current?.setSelectionRange(next.caret, next.caret);
    });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    areaRef.current = event.currentTarget;
    if (open) {
      if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && options.length > 0) {
        event.preventDefault();
        setActive(moveActive(Math.min(active, options.length - 1), event.key === 'ArrowDown' ? 1 : -1, options.length));
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        const option = options[Math.min(active, options.length - 1)];
        if (option && !event.nativeEvent.isComposing) {
          event.preventDefault();
          choose(option);
          return;
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setDismissed(true);
        return;
      }
    }
    onKeyDown?.(event);
  }

  const docs = options.filter((option) => option.kind === 'doc');
  const tasks = options.filter((option) => option.kind === 'task');
  const showEmpty = !loading && !failed && options.length === 0;

  function row(option: MentionOption, index: number) {
    return (
      <li
        key={option.ref}
        id={`${listId}-${String(index)}`}
        role="option"
        aria-selected={index === active}
        onMouseDown={(event) => {
          event.preventDefault();
          choose(option);
        }}
        className={cn(
          'flex min-h-9 cursor-pointer items-start gap-2 rounded-sm px-2 py-1 text-sm',
          index === active && 'bg-accent text-accent-foreground',
        )}
      >
        <RefChip code={option.ref} className="mt-0.5" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate">{option.title}</span>
          {option.location ? <span className="truncate text-xs text-muted-foreground">{option.location}</span> : null}
        </span>
      </li>
    );
  }

  return (
    <div data-slot="mention-textarea" className="relative">
      <Textarea
        {...props}
        ref={textareaRef}
        className={className}
        value={value}
        aria-controls={open ? listId : ownControls}
        aria-activedescendant={open ? (options.length > 0 ? `${listId}-${String(Math.min(active, options.length - 1))}` : undefined) : ownActive}
        {...(mentions ? { 'aria-autocomplete': 'list' as const } : {})}
        onChange={(event) => {
          areaRef.current = event.currentTarget;
          onValueChange(event.target.value);
          setCaret(event.target.selectionStart);
          onCaretChange?.(event.target.selectionStart);
          setActive(0);
          setDismissed(false);
        }}
        onSelect={(event) => {
          areaRef.current = event.currentTarget;
          setCaret(event.currentTarget.selectionStart);
          onCaretChange?.(event.currentTarget.selectionStart);
          onSelect?.(event);
        }}
        onKeyDown={handleKeyDown}
      />
      {open ? (
        <div
          id={listId}
          role="listbox"
          aria-label={m.docs.docsAndTasks}
          aria-busy={loading}
          className="absolute inset-x-0 top-full z-dropdown mt-1 flex max-h-72 flex-col overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-md"
        >
          {loading ? (
            <div role="status" className="flex items-center gap-2 px-2 py-2 text-sm text-muted-foreground">
              <LoaderCircleIcon aria-hidden className="size-4 animate-spin" />
              {MENTION_LOADING_TEXT}
            </div>
          ) : null}
          {failed && !loading ? (
            <div role="alert" className="flex flex-col items-start gap-2 px-2 py-2 text-sm">
              <p className="text-muted-foreground">{MENTION_ERROR_TEXT}</p>
              {mentions?.onRetry ? (
                <Button type="button" size="xs" variant="outline" onMouseDown={(event) => { event.preventDefault(); }} onClick={mentions.onRetry}>
                  {MENTION_RETRY_LABEL}
                </Button>
              ) : null}
            </div>
          ) : null}
          {showEmpty ? <p className="px-2 py-2 text-sm text-muted-foreground">{MENTION_EMPTY_TEXT}</p> : null}
          {docs.length > 0 ? (
            <ul role="group" aria-label={MENTION_DOCS_LABEL} className="flex flex-col">
              <li role="presentation" aria-hidden className="px-2 pt-1 pb-0.5 text-xs font-semibold text-muted-foreground">
                {MENTION_DOCS_LABEL}
              </li>
              {docs.map((option, index) => row(option, index))}
            </ul>
          ) : null}
          {tasks.length > 0 ? (
            <ul role="group" aria-label={MENTION_TASKS_LABEL} className="flex flex-col">
              <li role="presentation" aria-hidden className="px-2 pt-1 pb-0.5 text-xs font-semibold text-muted-foreground">
                {MENTION_TASKS_LABEL}
              </li>
              {tasks.map((option, index) => row(option, docs.length + index))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export { MentionTextarea, type MentionSearch, type MentionTextareaProps };
