import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { CircleAlertIcon } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';

import { Button } from '#components/button';
import { Kbd, KbdGroup } from '#components/kbd';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '#components/tabs';
import type { Actor } from '#lib/domain';
import { MENTION_HINT } from '#lib/mention';
import { fieldFocus } from '#lib/styles';

import { ActorAvatar } from './actor-avatar';
import { MarkdownText } from './markdown';
import { MentionTextarea, type MentionSearch } from './mention-textarea';
import { RefChip } from './ref-chip';

interface RefOption {
  ref: string;
  title: string;
}

interface CommentComposerProps {
  /** Who comments, shown next to the field. */
  author: Actor;
  /** Tasks suggested when typing TASK- or #. */
  refs?: RefOption[];
  /**
   * Markdown already written; empty is never sent. The text only leaves the field when the
   * submit succeeds: return `false` (or a promise that resolves `false` or
   * rejects) to keep it. Without a return, it counts as success.
   */
  onSubmit: (markdown: string) => boolean | Promise<boolean> | undefined;
  /** Submit in progress: the button shows a loading state (the composer already waits for the `onSubmit` promise). */
  pending?: boolean;
  /**
   * Called with the term typed after TASK- or # (without the trigger) and with the
   * empty text when the list closes: whoever searches on the server updates `refs`.
   */
  onQueryChange?: (query: string) => void;
  /** What prevented the submit; the written text stays in the field. */
  error?: string | null;
  /** The `@` mention of docs and tasks, searched on the server; without it, `@` does nothing and `#` or `TASK-` is the only citation. */
  mentions?: MentionSearch;
  /** Known titles of the refs (DOC-n), for the chips of the preview. */
  refTitles?: Readonly<Record<string, string>>;
  /** Initial text (for stories). */
  defaultValue?: string;
  className?: string;
}

const TRIGGER = /(?:^|\s)(#\S*|TASK-?\d*)$/i;

function refTrigger(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const match = TRIGGER.exec(before);
  const token = match?.[1];
  if (token === undefined) return null;
  return { start: caret - token.length, query: token.startsWith('#') ? token.slice(1).toLowerCase() : token.toLowerCase() };
}

function suggestionsFor(refs: RefOption[], query: string): RefOption[] {
  return refs
    .filter((option) => option.ref.toLowerCase().includes(query) || option.title.toLowerCase().includes(query))
    .slice(0, 5);
}

function CommentComposer({
  author,
  refs = [],
  onSubmit,
  pending = false,
  onQueryChange,
  error = null,
  mentions,
  refTitles,
  defaultValue = '',
  className,
}: CommentComposerProps) {
  const [chosen, setChosen] = useState<Readonly<Record<string, string>>>({});
  const titles = useMemo(() => ({ ...refTitles, ...chosen }), [refTitles, chosen]);
  const [draft, setDraft] = useState(defaultValue);
  const [caret, setCaret] = useState(defaultValue.length);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [sending, setSending] = useState(false);
  const mounted = useRef(true);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const listId = useId();

  const trigger = dismissed ? null : refTrigger(draft, caret);
  const options = trigger ? suggestionsFor(refs, trigger.query) : [];
  const listOpen = trigger !== null && options.length > 0;
  const query = trigger === null ? '' : trigger.query;

  useEffect(() => {
    onQueryChange?.(query);
  }, [query, onQueryChange]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function choose(option: RefOption) {
    if (!trigger) return;
    const inserted = `${option.ref} `;
    const next = `${draft.slice(0, trigger.start)}${inserted}${draft.slice(caret)}`;
    setDraft(next);
    const position = trigger.start + inserted.length;
    setCaret(position);
    setActive(0);
    window.requestAnimationFrame(() => {
      areaRef.current?.focus();
      areaRef.current?.setSelectionRange(position, position);
    });
  }

  function clear() {
    setDraft('');
    setCaret(0);
  }

  function submit() {
    const text = draft.trim();
    if (text === '' || pending || sending) return;
    const outcome = onSubmit(text);
    if (typeof outcome !== 'object') {
      if (outcome !== false) clear();
      return;
    }
    setSending(true);
    outcome.then(
      (done) => {
        if (!mounted.current) return;
        setSending(false);
        if (done) clear();
      },
      () => {
        if (mounted.current) setSending(false);
      },
    );
  }

  return (
    <form
      data-slot="comment-composer"
      className={cn('flex gap-3', className)}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <ActorAvatar actor={author} size="sm" withTooltip={false} className="mt-1" />
      <Tabs defaultValue="write" className="min-w-0 flex-1 gap-2">
        <div className="flex items-center justify-between gap-2">
          <TabsList>
            <TabsTrigger value="write">{m.tasks.write}</TabsTrigger>
            <TabsTrigger value="preview">{m.tasks.preview}</TabsTrigger>
          </TabsList>
          <span className="hidden text-xs text-muted-foreground sm:inline">
            {mentions ? m.tasks.markdownWithHint({ hint: MENTION_HINT }) : m.tasks.markdownRefHint}
          </span>
        </div>
        {error ? (
          <p role="alert" className="flex gap-2 rounded-md border border-destructive/40 bg-destructive/8 px-2.5 py-2 text-sm text-foreground">
            <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
            <span>
              <span className="font-bold">{m.tasks.commentNotSent}</span> {error}
            </span>
          </p>
        ) : null}
        <TabsContent value="write" className="relative">
          <MentionTextarea
            textareaRef={areaRef}
            aria-label={m.tasks.writeComment}
            placeholder={m.tasks.commentPlaceholder}
            className="min-h-16"
            aria-controls={listOpen ? listId : undefined}
            aria-activedescendant={listOpen ? `${listId}-${String(active)}` : undefined}
            aria-autocomplete="list"
            value={draft}
            mentions={mentions}
            onChoose={(option) => {
              setChosen((current) => ({ ...current, [option.ref]: option.title }));
            }}
            onValueChange={(next) => {
              setDraft(next);
              setActive(0);
              setDismissed(false);
            }}
            onCaretChange={setCaret}
            onKeyDown={(event) => {
              if (listOpen) {
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault();
                  const step = event.key === 'ArrowDown' ? 1 : -1;
                  setActive((active + step + options.length) % options.length);
                  return;
                }
                if (event.key === 'Enter' || event.key === 'Tab') {
                  const option = options[active];
                  if (option) {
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
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                submit();
              }
            }}
          />
          {listOpen ? (
            <ul
              id={listId}
              role="listbox"
              aria-label={m.tasks.suggestedTasks}
              className="absolute inset-x-0 top-full z-dropdown mt-1 flex flex-col rounded-lg border border-border bg-popover p-1 shadow-md"
            >
              {options.map((option, index) => (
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
                    'flex min-h-8 cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-sm',
                    index === active && 'bg-accent text-accent-foreground',
                  )}
                >
                  <RefChip code={option.ref} />
                  <span className="min-w-0 flex-1 truncate">{option.title}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </TabsContent>
        <TabsContent value="preview" className={cn('min-h-16 rounded-md border border-border bg-card px-3 py-2', fieldFocus)}>
          {draft.trim() === '' ? (
            <span className="text-sm text-muted-foreground">{m.tasks.nothingToPreview}</span>
          ) : (
            <MarkdownText refs docRefs refTitles={titles}>
              {draft}
            </MarkdownText>
          )}
        </TabsContent>
        <div className="flex items-center justify-end gap-3">
          <span className="hidden items-center gap-1 text-xs text-muted-foreground sm:flex">
            <KbdGroup>
              <Kbd>{m.tasks.keyCtrl}</Kbd>
              <Kbd>{m.tasks.keyEnter}</Kbd>
            </KbdGroup>
            {m.tasks.sends}
          </span>
          <Button type="submit" size="sm" loading={pending || sending} disabled={draft.trim() === ''}>
            {m.tasks.comment}
          </Button>
        </div>
      </Tabs>
    </form>
  );
}

export { CommentComposer, type CommentComposerProps, type RefOption };
