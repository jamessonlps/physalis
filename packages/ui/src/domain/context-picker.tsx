import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { CheckIcon, FileTextIcon, FolderIcon, LoaderCircleIcon, PaperclipIcon, PlusIcon, SquareCheckBigIcon, XIcon, type LucideIcon } from 'lucide-react';
import { useId, useRef, useState, type ReactNode } from 'react';

import { Button } from '#components/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '#components/command';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/tooltip';
import {
  CHAT_CONTEXT_KINDS,
  CHAT_CONTEXT_KIND_LABEL,
  CHAT_CONTEXT_KIND_PLURAL_LABEL,
  contextKey,
  type ChatContextItem,
  type ChatContextKind,
} from '#lib/chat';
import { focusRing } from '#lib/styles';

const KIND_ICON: Record<ChatContextKind, LucideIcon> = {
  task: SquareCheckBigIcon,
  list: FolderIcon,
  doc: FileTextIcon,
  file: PaperclipIcon,
};

interface ContextChipProps {
  item: ChatContextItem;
  onRemove?: (item: ChatContextItem) => void;
  className?: string;
}

function ContextChip({ item, onRemove, className }: ContextChipProps) {
  const upload = item.upload;
  const uploading = upload?.status === 'uploading';
  const failed = upload?.status === 'failed';
  const Icon = uploading ? LoaderCircleIcon : KIND_ICON[item.kind];
  return (
    <span
      data-slot="context-chip"
      data-kind={item.kind}
      data-upload={upload?.status}
      className={cn(
        'inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-md border border-border bg-secondary pl-1.5 text-xs text-secondary-foreground',
        failed && 'border-destructive/40 bg-destructive/8',
        onRemove ? 'pr-0.5' : 'pr-1.5',
        className,
      )}
    >
      <Icon aria-hidden className={cn('size-3.5 shrink-0 text-muted-foreground', uploading && 'animate-spin motion-reduce:animate-none')} />
      <span className="sr-only">{CHAT_CONTEXT_KIND_LABEL[item.kind]}: </span>
      {item.kind === 'task' && item.hint ? <span className="shrink-0 font-mono font-semibold text-primary">{item.hint}</span> : null}
      <span className="min-w-0 truncate font-semibold">{item.label}</span>
      {uploading ? <span className="shrink-0 text-muted-foreground tabular-nums">{m.chat.uploading({ progress: String(upload.progress) })}</span> : null}
      {failed ? <span className="min-w-0 truncate text-destructive">{m.chat.uploadFailed({ error: upload.error ?? m.chat.uploadFailedDefault })}</span> : null}
      {onRemove ? (
        <button
          type="button"
          aria-label={uploading ? m.chat.cancelUpload({ label: item.label }) : m.chat.removeFromContext({ label: item.label })}
          className={cn(
            'flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors duration-fast hover:bg-accent hover:text-foreground',
            focusRing,
          )}
          onClick={() => {
            onRemove(item);
          }}
        >
          <XIcon aria-hidden className="size-3" />
        </button>
      ) : null}
    </span>
  );
}

interface ContextChipsProps {
  items: ChatContextItem[];
  onRemove?: (item: ChatContextItem) => void;
  className?: string;
}

function ContextChips({ items, onRemove, className }: ContextChipsProps) {
  if (items.length === 0) return null;
  return (
    <ul aria-label={m.chat.contextLabel} className={cn('flex flex-wrap gap-1', className)}>
      {items.map((item) => (
        <li key={contextKey(item)} className="min-w-0 max-w-full">
          <ContextChip item={item} {...(onRemove ? { onRemove } : {})} />
        </li>
      ))}
    </ul>
  );
}

interface ContextPickerProps {
  /** Everything that can enter the context: tasks, lists, docs and files. */
  options: ChatContextItem[];
  /** What is already in the context. */
  selected: ChatContextItem[];
  onAdd: (item: ChatContextItem) => void;
  /** With this function, choosing a context item again removes it; without it, the item stays checked and disabled. */
  onRemove?: (item: ChatContextItem) => void;
  /** With this function, "Upload files" appears; the chosen files arrive here. */
  onAttachFiles?: (files: File[]) => void;
  disabled?: boolean;
  /** Own trigger (receives asChild); without it, the + button of the composer. */
  children?: ReactNode;
  /** Open on mount (for stories). */
  defaultOpen?: boolean;
  /** Search already filled in (for stories). */
  defaultQuery?: string;
  /**
   * With this function, the search is on the server: each text in the field arrives here, the menu does not filter and shows exactly
   * `options`, in groups by type.
   */
  onQueryChange?: (query: string) => void;
  /** The server search is in progress: the "Searching…" line appears under the field and the previous list stays. */
  loading?: boolean;
  /** The server search did not respond: the menu shows the warning with "Try again" (`onRetry`). */
  error?: boolean;
  onRetry?: () => void;
}

function ContextPicker({
  options,
  selected,
  onAdd,
  onRemove,
  onAttachFiles,
  disabled = false,
  children,
  defaultOpen = false,
  defaultQuery = '',
  onQueryChange,
  loading = false,
  error = false,
  onRetry,
}: ContextPickerProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [query, setQuery] = useState(defaultQuery);
  const fileInput = useRef<HTMLInputElement>(null);
  const fileInputId = useId();
  const chosen = new Set(selected.map(contextKey));
  const kinds = CHAT_CONTEXT_KINDS.filter((kind) => options.some((item) => item.kind === kind));
  const remote = onQueryChange !== undefined;

  function changeQuery(next: string) {
    setQuery(next);
    onQueryChange?.(next);
  }

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (!next && query !== '') changeQuery('');
  }

  const trigger = children ? (
    <PopoverTrigger asChild disabled={disabled}>
      {children}
    </PopoverTrigger>
  ) : (
    <Tooltip>
      <TooltipTrigger asChild>
        <PopoverTrigger asChild disabled={disabled}>
          <Button variant="ghost" size="icon-sm" aria-label={m.chat.addToContext} disabled={disabled}>
            <PlusIcon />
          </Button>
        </PopoverTrigger>
      </TooltipTrigger>
      <TooltipContent>{m.chat.addToContext}</TooltipContent>
    </Tooltip>
  );

  const menu = (
    <>
      <CommandInput placeholder={m.chat.searchContext} value={query} onValueChange={changeQuery} />
      {remote && loading ? (
        <p role="status" className="flex items-center gap-1.5 border-b border-border px-3 py-1.5 text-xs text-muted-foreground">
          <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
          {m.chat.searching}
        </p>
      ) : null}
      {remote && error ? (
        <div role="alert" className="flex items-center gap-2 border-b border-border px-3 py-2 text-sm">
          <span className="min-w-0 flex-1 font-semibold">{m.chat.searchFailed}</span>
          {onRetry ? (
            <Button size="sm" variant="outline" onClick={onRetry}>
              {m.common.tryAgain}
            </Button>
          ) : null}
        </div>
      ) : null}
      <CommandList>
        {remote && (loading || error) ? null : <CommandEmpty>{m.chat.noMatch}</CommandEmpty>}
        {kinds.map((kind) => (
          <CommandGroup key={kind} heading={CHAT_CONTEXT_KIND_PLURAL_LABEL[kind]}>
            {options
              .filter((item) => item.kind === kind)
              .map((item) => {
                const Icon = KIND_ICON[kind];
                const isChosen = chosen.has(contextKey(item));
                return (
                  <CommandItem
                    key={contextKey(item)}
                    value={`${item.label} ${item.hint ?? ''} ${contextKey(item)}`}
                    disabled={isChosen && !onRemove}
                    onSelect={() => {
                      if (isChosen) onRemove?.(item);
                      else onAdd(item);
                      handleOpenChange(false);
                    }}
                  >
                    <Icon aria-hidden className="text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {item.hint ? (
                      <span className={cn('shrink-0 text-xs text-muted-foreground', kind === 'task' && 'font-mono font-semibold')}>
                        {item.hint}
                      </span>
                    ) : null}
                    {isChosen ? <CheckIcon aria-label={m.chat.inContext} className="text-primary" /> : null}
                  </CommandItem>
                );
              })}
          </CommandGroup>
        ))}
      </CommandList>
    </>
  );

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      {trigger}
      <PopoverContent align="start" side="top" className="w-80 p-0">
        {remote ? (
          <Command label={m.chat.addToContext} shouldFilter={false}>
            {menu}
          </Command>
        ) : (
          <Command label={m.chat.addToContext}>{menu}</Command>
        )}
        {onAttachFiles ? (
          <div className="border-t border-border p-1">
            <input
              ref={fileInput}
              id={fileInputId}
              type="file"
              multiple
              tabIndex={-1}
              className="sr-only"
              aria-label={m.chat.chooseFiles}
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = '';
                if (files.length === 0) return;
                onAttachFiles(files);
                handleOpenChange(false);
              }}
            />
            <button
              type="button"
              className={cn(
                'flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-sm px-2 text-left text-sm transition-colors duration-fast hover:bg-accent',
                focusRing,
              )}
              onClick={() => {
                fileInput.current?.click();
              }}
            >
              <PaperclipIcon aria-hidden className="size-4 text-muted-foreground" />
              <span className="flex-1">{m.chat.uploadFiles}</span>
              <span className="text-xs text-muted-foreground">{m.chat.orDragAndDrop}</span>
            </button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

export { ContextChip, ContextChips, ContextPicker, type ContextChipProps, type ContextChipsProps, type ContextPickerProps };
