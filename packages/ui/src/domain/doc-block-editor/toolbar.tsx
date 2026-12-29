import { m } from '@physalis/i18n';
import { cn } from 'cn';
import {
  AtSignIcon,
  BoldIcon,
  ChevronDownIcon,
  CodeIcon,
  Columns3Icon,
  ItalicIcon,
  LinkIcon,
  PilcrowIcon,
  PlusIcon,
  Rows3Icon,
  StrikethroughIcon,
  UnderlineIcon,
  type LucideIcon,
} from 'lucide-react';
import { useEditorRef, useEditorSelector } from 'platejs/react';
import { useState, type ReactNode } from 'react';

import { Button } from '#components/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuShortcut, DropdownMenuTrigger } from '#components/dropdown-menu';
import { Input } from '#components/input';
import { Kbd } from '#components/kbd';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/tooltip';
import {
  activeBlockKind,
  addTableColumn,
  addTableRow,
  currentLinkUrl,
  hasDocMark,
  inLink,
  inTable,
  removeDocLink,
  removeTableColumn,
  removeTableRow,
  setBlockKind,
  setDocLink,
  toggleDocMark,
  type DocMark,
} from './commands';
import { DOC_BLOCK_CATALOG, blockKindEntries } from './catalog';

const BLOCK_KIND_ENTRIES = blockKindEntries(DOC_BLOCK_CATALOG);

const MARKS: readonly { mark: DocMark; label: string; icon: LucideIcon; keys: string }[] = [
  { mark: 'bold', label: m.docs.markBold, icon: BoldIcon, keys: 'Ctrl B' },
  { mark: 'italic', label: m.docs.markItalic, icon: ItalicIcon, keys: 'Ctrl I' },
  { mark: 'underline', label: m.docs.markUnderline, icon: UnderlineIcon, keys: 'Ctrl U' },
  { mark: 'strikethrough', label: m.docs.markStrikethrough, icon: StrikethroughIcon, keys: 'Ctrl Shift X' },
  { mark: 'code', label: m.docs.markCode, icon: CodeIcon, keys: 'Ctrl E' },
];

function keepSelection(event: { preventDefault: () => void }) {
  event.preventDefault();
}

function ToolButton({
  label,
  keys,
  pressed,
  onClick,
  children,
}: {
  label: string;
  keys?: string;
  pressed?: boolean;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          {...(pressed === undefined ? {} : { 'aria-pressed': pressed })}
          className={cn(pressed && 'bg-accent text-accent-foreground')}
          onMouseDown={keepSelection}
          {...(onClick ? { onClick } : {})}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {label}
        {keys ? <Kbd>{keys}</Kbd> : null}
      </TooltipContent>
    </Tooltip>
  );
}

function BlockMenu() {
  const editor = useEditorRef();
  const kind = useEditorSelector((current) => activeBlockKind(current), []);
  const active = BLOCK_KIND_ENTRIES.find(({ block }) => block === kind)?.entry ?? BLOCK_KIND_ENTRIES[0]?.entry;
  const ActiveIcon = active?.icon ?? PilcrowIcon;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="sm" aria-label={m.docs.blockType} onMouseDown={keepSelection}>
          <ActiveIcon aria-hidden />
          <span className="hidden sm:inline">{active?.label ?? m.docs.blockParagraph}</span>
          <ChevronDownIcon aria-hidden className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          editor.tf.focus();
        }}
      >
        {BLOCK_KIND_ENTRIES.map(({ entry, block }) => (
          <DropdownMenuItem
            key={entry.id}
            onSelect={() => {
              setBlockKind(editor, block);
            }}
          >
            <entry.icon aria-hidden />
            {entry.label}
            {entry.hint ? <DropdownMenuShortcut>{entry.hint}</DropdownMenuShortcut> : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function LinkButton() {
  const editor = useEditorRef();
  const linked = useEditorSelector((current) => inLink(current), []);
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [invalid, setInvalid] = useState(false);

  function apply() {
    if (!setDocLink(editor, url)) {
      setInvalid(true);
      return;
    }
    setOpen(false);
    editor.tf.focus();
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setUrl(currentLinkUrl(editor));
          setInvalid(false);
        }
        setOpen(next);
      }}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={m.docs.link}
              aria-pressed={linked}
              className={cn(linked && 'bg-accent text-accent-foreground')}
              onMouseDown={keepSelection}
            >
              <LinkIcon aria-hidden />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>{m.docs.link}</TooltipContent>
      </Tooltip>
      <PopoverContent
        align="start"
        className="flex flex-col gap-2 p-3"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
        }}
      >
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            apply();
          }}
        >
          <label htmlFor="doc-link-url" className="text-xs font-semibold text-muted-foreground">
            {m.docs.linkAddress}
          </label>
          <Input
            id="doc-link-url"
            inputMode="url"
            placeholder={m.docs.linkPlaceholder}
            value={url}
            aria-invalid={invalid}
            onChange={(event) => {
              setUrl(event.target.value);
              setInvalid(false);
            }}
          />
          {invalid ? <p className="text-xs text-destructive">{m.docs.linkInvalid}</p> : null}
          <div className="flex justify-end gap-2">
            {linked ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  removeDocLink(editor);
                  setOpen(false);
                  editor.tf.focus();
                }}
              >
                {m.docs.linkRemove}
              </Button>
            ) : null}
            <Button type="submit" size="sm">
              {m.docs.linkApply}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

function TableTools() {
  const editor = useEditorRef();
  return (
    <div role="group" aria-label={m.docs.table} className="flex flex-wrap items-center gap-1 border-t border-border px-2 py-1">
      <span className="px-1 text-xs font-semibold text-muted-foreground">{m.docs.table}</span>
      <Button type="button" variant="ghost" size="sm" onMouseDown={keepSelection} onClick={() => { addTableRow(editor); }}>
        <Rows3Icon aria-hidden />
        {m.docs.tableAddRow}
      </Button>
      <Button type="button" variant="ghost" size="sm" onMouseDown={keepSelection} onClick={() => { removeTableRow(editor); }}>
        <Rows3Icon aria-hidden />
        {m.docs.tableRemoveRow}
      </Button>
      <Button type="button" variant="ghost" size="sm" onMouseDown={keepSelection} onClick={() => { addTableColumn(editor); }}>
        <Columns3Icon aria-hidden />
        {m.docs.tableAddColumn}
      </Button>
      <Button type="button" variant="ghost" size="sm" onMouseDown={keepSelection} onClick={() => { removeTableColumn(editor); }}>
        <Columns3Icon aria-hidden />
        {m.docs.tableRemoveColumn}
      </Button>
    </div>
  );
}

interface DocBlockToolbarProps {
  status: ReactNode;
  onMention: (anchor: { x: number; y: number }) => void;
  onInsertBlock: (anchor: { x: number; y: number }) => void;
}

export function DocBlockToolbar({ status, onMention, onInsertBlock }: DocBlockToolbarProps) {
  const editor = useEditorRef();
  const marks = useEditorSelector(
    (current) => MARKS.map(({ mark }) => hasDocMark(current, mark)).join(','),
    [],
  ).split(',');
  const tableActive = useEditorSelector((current) => inTable(current), []);
  return (
    <div data-slot="doc-block-toolbar" className="sticky top-0 z-sticky rounded-lg border border-border bg-card">
      <div role="toolbar" aria-label={m.docs.toolbarLabel} className="flex flex-wrap items-center gap-1 px-2 py-1">
        <BlockMenu />
        <span aria-hidden className="mx-1 h-5 w-px bg-border" />
        {MARKS.map(({ mark, label, icon: Icon, keys }, index) => (
          <ToolButton
            key={mark}
            label={label}
            keys={keys}
            pressed={marks[index] === 'true'}
            onClick={() => {
              toggleDocMark(editor, mark);
            }}
          >
            <Icon aria-hidden />
          </ToolButton>
        ))}
        <span aria-hidden className="mx-1 h-5 w-px bg-border" />
        <LinkButton />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={m.docs.blockMenuLabel}
              onMouseDown={keepSelection}
              onClick={(event) => {
                const box = event.currentTarget.getBoundingClientRect();
                onInsertBlock({ x: box.left, y: box.bottom });
              }}
            >
              <PlusIcon aria-hidden />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {m.docs.blockMenuLabel}
            <Kbd>/</Kbd>
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={m.docs.mention}
              onMouseDown={keepSelection}
              onClick={(event) => {
                const box = event.currentTarget.getBoundingClientRect();
                onMention({ x: box.left, y: box.bottom });
              }}
            >
              <AtSignIcon aria-hidden />
              <span className="hidden sm:inline">{m.docs.mention}</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {m.docs.mentionTaskOrDoc}
            <Kbd>@</Kbd>
          </TooltipContent>
        </Tooltip>
        <span className="ms-auto flex items-center pe-1">{status}</span>
      </div>
      {tableActive ? <TableTools /> : null}
    </div>
  );
}
