import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { ArrowUpIcon, SquareIcon } from 'lucide-react';
import { useState, type DragEvent } from 'react';

import { Button } from '#components/button';
import { Kbd, KbdGroup } from '#components/kbd';
import { RichMessage } from '#components/rich-message';
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/tooltip';
import { isUploadingContext, type ChatContextItem, type ChatProvider, type ChatSelection } from '#lib/chat';

import { ContextChips, ContextPicker } from './context-picker';
import { ModelPicker } from './model-picker';

const ENTER = 'Enter';
const SHIFT = 'Shift';

interface ChatComposerProps {
  /** Sends the question; the text is never empty. */
  onSend: (text: string) => void;
  /** The answer is in progress: the "Send" button becomes "Stop". */
  generating?: boolean;
  onStop?: () => void;
  /** What is already in the context, as removable chips. */
  context: ChatContextItem[];
  /** Everything the "+" menu offers. */
  contextOptions: ChatContextItem[];
  onAddContext: (item: ChatContextItem) => void;
  onRemoveContext: (item: ChatContextItem) => void;
  /** Files chosen or dropped in the composer. */
  onAttachFiles?: (files: File[]) => void;
  /** With this function the "+" menu searches on the server (see `ContextPicker`): each text in its field arrives here. */
  onContextQueryChange?: (query: string) => void;
  /** The "+" menu search is in progress. */
  contextLoading?: boolean;
  /** The "+" menu search did not respond; `onContextRetry` retries. */
  contextError?: boolean;
  onContextRetry?: () => void;
  providers: ChatProvider[];
  selection: ChatSelection;
  onSelectionChange: (selection: ChatSelection) => void;
  /** Why writing is not possible now (limit reached); the field is disabled and shows the reason. The model picker stays free. */
  blockedReason?: string;
  /** Esc with the empty field: usually closes the chat panel. */
  onEscapeWhenEmpty?: () => void;
  /** Initial text of the field (for stories). */
  defaultValue?: string;
  /** Focuses the field on mount, as when the panel opens. */
  autoFocus?: boolean;
  /** "+" menu open on mount (for stories). */
  defaultContextOpen?: boolean;
  /** Model menu open on mount (for stories). */
  defaultModelOpen?: boolean;
  placeholder?: string;
  className?: string;
}

function ChatComposer({
  onSend,
  generating = false,
  onStop,
  context,
  contextOptions,
  onAddContext,
  onRemoveContext,
  onAttachFiles,
  onContextQueryChange,
  contextLoading = false,
  contextError = false,
  onContextRetry,
  providers,
  selection,
  onSelectionChange,
  blockedReason,
  onEscapeWhenEmpty,
  defaultValue = '',
  autoFocus = false,
  defaultContextOpen = false,
  defaultModelOpen = false,
  placeholder = m.chat.composerPlaceholder,
  className,
}: ChatComposerProps) {
  const [draft, setDraft] = useState(defaultValue);
  const [dragging, setDragging] = useState(false);
  const blocked = blockedReason !== undefined;
  const uploading = isUploadingContext(context);
  const canSend = draft.trim() !== '' && !blocked && !generating && !uploading;

  function send() {
    if (!canSend) return;
    onSend(draft.trim());
    setDraft('');
  }

  function onDragOver(event: DragEvent) {
    if (!onAttachFiles || blocked || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    setDragging(true);
  }

  function onDrop(event: DragEvent) {
    setDragging(false);
    if (!onAttachFiles || blocked) return;
    const files = Array.from(event.dataTransfer.files);
    if (files.length === 0) return;
    event.preventDefault();
    onAttachFiles(files);
  }

  return (
    <form
      data-slot="chat-composer"
      className={cn('flex flex-col gap-1.5', className)}
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <div
        onDragOver={onDragOver}
        onDragLeave={() => {
          setDragging(false);
        }}
        onDrop={onDrop}
        className={cn(
          'relative flex flex-col gap-1 rounded-xl border border-input bg-card p-2 shadow-xs transition-colors duration-fast',
          'focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/25',
          dragging && 'border-primary bg-primary/6',
        )}
      >
        {context.length > 0 ? <ContextChips items={context} onRemove={onRemoveContext} className="px-0.5 pt-0.5" /> : null}
        <textarea
          aria-label={m.chat.composerLabel}
          rows={1}
          autoFocus={autoFocus}
          disabled={blocked}
          placeholder={blocked ? blockedReason : placeholder}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              send();
            }
            if (event.key === 'Escape' && draft === '' && onEscapeWhenEmpty) {
              event.preventDefault();
              onEscapeWhenEmpty();
            }
          }}
          className="max-h-40 min-h-9 w-full field-sizing-content resize-none bg-transparent px-1.5 py-1.5 text-base leading-snug text-foreground outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-60"
        />
        <div className="flex items-center gap-1">
          <ContextPicker
            options={contextOptions}
            selected={context}
            onAdd={onAddContext}
            onRemove={onRemoveContext}
            disabled={blocked}
            defaultOpen={defaultContextOpen}
            {...(onAttachFiles ? { onAttachFiles } : {})}
            {...(onContextQueryChange ? { onQueryChange: onContextQueryChange, loading: contextLoading, error: contextError } : {})}
            {...(onContextRetry ? { onRetry: onContextRetry } : {})}
          />
          <span className="flex-1" />
          <ModelPicker providers={providers} value={selection} onChange={onSelectionChange} defaultOpen={defaultModelOpen} />
          {generating ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button type="button" size="icon-sm" variant="default" aria-label={m.chat.stopResponse} onClick={onStop}>
                  <SquareIcon className="fill-current" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{m.chat.stopResponse}</TooltipContent>
            </Tooltip>
          ) : (
            <Button type="submit" size="icon-sm" aria-label={m.chat.sendMessage} disabled={!canSend}>
              <ArrowUpIcon />
            </Button>
          )}
        </div>
        {dragging ? (
          <p
            aria-hidden
            className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-xl bg-card/90 text-sm font-semibold text-primary"
          >
            {m.chat.dropToAdd}
          </p>
        ) : null}
      </div>
      {uploading ? (
        <p role="status" className="text-center text-2xs text-muted-foreground">
          {m.chat.waitForUploads}
        </p>
      ) : null}
      <p className={cn('hidden items-center justify-center gap-1 text-2xs text-muted-foreground', !uploading && 'sm:flex')}>
        <RichMessage text={m.chat.enterSends} marks={{ key: () => <Kbd>{ENTER}</Kbd> }} />
        <span aria-hidden>·</span>
        <RichMessage
          text={m.chat.shiftEnterBreaks}
          marks={{
            keys: () => (
              <KbdGroup>
                <Kbd>{SHIFT}</Kbd>
                <Kbd>{ENTER}</Kbd>
              </KbdGroup>
            ),
          }}
        />
      </p>
    </form>
  );
}

export { ChatComposer, type ChatComposerProps };
