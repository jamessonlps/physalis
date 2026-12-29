import { m } from '@physalis/i18n';
import { ChevronRightIcon, CircleAlertIcon, FolderIcon, FolderOpenIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';

import { Button } from '#components/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '#components/dialog';
import { Input } from '#components/input';
import { Label } from '#components/label';
import { RichMessage } from '#components/rich-message';
import { ScrollArea } from '#components/scroll-area';
import { Skeleton } from '#components/skeleton';
import {
  backupFolderLabel,
  checkNewFolderName,
  folderCrumbs,
  folderRootName,
  type FolderBrowserState,
} from '#lib/backup';

interface FolderPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The root path on the computer; `null` when it is not known, and the trail calls the root "Root folder". */
  rootLabel: string | null;
  /** What the browser shows: idle, opening a folder, the open folder or the failure. */
  browser: FolderBrowserState;
  /** Opens a folder (the path relative to the root; `''` is the root). Also redoes the read that failed. */
  onBrowse: (path: string) => void;
  /** The chosen folder: the open one or, with a name in "New subfolder", the new subfolder inside it. The caller closes the dialog. */
  onChoose: (path: string) => void;
  /** The name that "New subfolder" already brings when opened. */
  defaultNewName?: string;
}

function currentPathOf(browser: FolderBrowserState): string {
  if (browser.status === 'ready') return browser.listing.path;
  return browser.status === 'idle' ? '' : browser.path;
}

const SKELETON_WIDTHS = ['w-40', 'w-56', 'w-32', 'w-48'] as const;

function Trail({ rootLabel, path, onBrowse }: { rootLabel: string | null; path: string; onBrowse: (path: string) => void }) {
  const crumbs = folderCrumbs(path);
  const crumbClass = 'max-w-48 truncate rounded-sm px-1.5 py-1 text-sm';
  const linkClass = `${crumbClass} cursor-pointer font-medium text-muted-foreground transition-colors duration-fast hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:outline-none`;
  return (
    <nav aria-label={m.shell.folderPath}>
      <ol className="flex flex-wrap items-center gap-x-0.5 gap-y-1">
        <li className="flex min-w-0 items-center gap-0.5">
          {path === '' ? (
            <span aria-current="page" title={rootLabel ?? undefined} className={`${crumbClass} font-semibold text-foreground`}>
              {folderRootName(rootLabel)}
            </span>
          ) : (
            <button
              type="button"
              title={rootLabel ?? undefined}
              aria-label={m.shell.openRootFolder({ name: folderRootName(rootLabel) })}
              className={linkClass}
              onClick={() => {
                onBrowse('');
              }}
            >
              {folderRootName(rootLabel)}
            </button>
          )}
        </li>
        {crumbs.map((crumb, index) => (
          <li key={crumb.path} className="flex min-w-0 items-center gap-0.5">
            <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            {index === crumbs.length - 1 ? (
              <span aria-current="page" className={`${crumbClass} font-semibold text-foreground`}>
                {crumb.name}
              </span>
            ) : (
              <button
                type="button"
                className={linkClass}
                onClick={() => {
                  onBrowse(crumb.path);
                }}
              >
                {crumb.name}
              </button>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

function ListState({ browser, onOpen, onBrowse }: { browser: FolderBrowserState; onOpen: (path: string) => void; onBrowse: (path: string) => void }) {
  const listRef = useRef<HTMLUListElement>(null);

  if (browser.status === 'idle' || browser.status === 'loading') {
    return (
      <div role="status" aria-busy className="flex flex-col gap-2 py-1">
        {SKELETON_WIDTHS.map((width) => (
          <Skeleton key={width} className={`h-8 ${width} max-w-full`} />
        ))}
        <span className="sr-only">{m.shell.loadingFolders}</span>
      </div>
    );
  }

  if (browser.status === 'error') {
    return (
      <div role="alert" className="flex gap-3 rounded-lg border border-destructive/40 bg-destructive/8 p-3 text-sm text-foreground">
        <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex flex-col gap-0.5">
            <p className="font-bold">{m.shell.folderFailed}</p>
            <p className="text-pretty">{browser.message}</p>
          </div>
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                onBrowse(browser.path);
              }}
            >
              {m.common.tryAgain}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const { entries, truncated } = browser.listing;

  function moveFocus(event: KeyboardEvent<HTMLUListElement>) {
    const items = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
    const at = items.findIndex((item) => item === document.activeElement);
    const next =
      event.key === 'ArrowDown' ? Math.min(at + 1, items.length - 1) : event.key === 'ArrowUp' ? Math.max(at - 1, 0) : event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : null;
    if (next === null) return;
    event.preventDefault();
    items[next]?.focus();
  }

  return (
    <div className="flex flex-col gap-2">
      {entries.length === 0 ? (
        <div className="flex flex-col items-center gap-1 rounded-md border border-dashed border-border px-3 py-6 text-center">
          <FolderOpenIcon aria-hidden className="size-5 text-muted-foreground" />
          <p className="text-sm font-semibold text-foreground">{m.shell.noSubfolders}</p>
          <p className="text-xs text-muted-foreground">{m.shell.noSubfoldersHint}</p>
        </div>
      ) : (
        <ScrollArea className="max-h-64 rounded-md border border-border" viewportClassName="max-h-64">
          <ul ref={listRef} data-slot="folder-list" aria-label={m.shell.folders} onKeyDown={moveFocus} className="flex flex-col p-1">
            {entries.map((entry) => (
              <li key={entry.path}>
                <button
                  type="button"
                  className="flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm text-foreground transition-colors duration-fast hover:bg-accent focus-visible:bg-accent focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:outline-none"
                  onClick={() => {
                    onOpen(entry.path);
                  }}
                >
                  <FolderIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                  <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                </button>
              </li>
            ))}
          </ul>
        </ScrollArea>
      )}
      {truncated ? (
        <p className="text-xs text-pretty text-muted-foreground">
          {m.shell.foldersTruncated}
        </p>
      ) : null}
    </div>
  );
}

function FolderPickerPanel({ rootLabel, browser, onBrowse, onChoose, onCancel, defaultNewName = '' }: Omit<FolderPickerProps, 'open' | 'onOpenChange'> & { onCancel: () => void }) {
  const [newName, setNewName] = useState(defaultNewName);
  const contentRef = useRef<HTMLDivElement>(null);
  const navigated = useRef(false);
  const currentPath = currentPathOf(browser);
  const ready = browser.status === 'ready';
  const hasName = newName.trim() !== '';
  const check = hasName ? checkNewFolderName(currentPath, newName) : null;
  const target = check === null ? currentPath : check.ok ? check.path : null;
  const canChoose = ready && target !== null;
  const nameError = check !== null && !check.ok ? check.error : null;
  const nameId = useId();
  const messageId = useId();

  const listingPath = browser.status === 'ready' ? browser.listing.path : null;
  useEffect(() => {
    if (listingPath === null || !navigated.current) return;
    navigated.current = false;
    const root = contentRef.current;
    const first = root?.querySelector<HTMLElement>('ul[data-slot="folder-list"] button') ?? root?.querySelector<HTMLElement>('nav button');
    first?.focus();
  }, [listingPath]);

  function browse(path: string) {
    navigated.current = true;
    onBrowse(path);
  }

  return (
    <div ref={contentRef} className="contents">
      <DialogHeader>
        <DialogTitle>{m.shell.chooseFolder}</DialogTitle>
        <DialogDescription>
          {m.shell.chooseFolderDescription}
          {rootLabel === null ? null : <span className="mt-1 block font-mono text-xs wrap-anywhere">{rootLabel}</span>}
        </DialogDescription>
      </DialogHeader>
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (canChoose) onChoose(target);
        }}
      >
        <Trail rootLabel={rootLabel} path={currentPath} onBrowse={browse} />
        <ListState browser={browser} onOpen={browse} onBrowse={browse} />
        <div className="flex flex-col gap-1">
          <Label htmlFor={nameId}>{m.shell.newSubfolder}</Label>
          <Input
            id={nameId}
            value={newName}
            autoComplete="off"
            spellCheck={false}
            placeholder={m.shell.subfolderName}
            aria-invalid={nameError === null ? undefined : true}
            aria-describedby={messageId}
            onChange={(event) => {
              setNewName(event.target.value);
            }}
          />
          <p id={messageId} className={nameError === null ? 'text-xs text-pretty text-muted-foreground' : 'text-xs text-pretty text-destructive'}>
            {nameError ?? m.shell.subfolderPending}
          </p>
        </div>
        {ready && target !== null ? (
          <p className="text-xs text-muted-foreground">
            <RichMessage
              text={m.shell.folderToUse}
              marks={{ path: () => <span className="font-mono wrap-anywhere text-foreground">{backupFolderLabel(rootLabel, target)}</span> }}
            />
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onCancel}>
            {m.common.cancel}
          </Button>
          <Button type="submit" disabled={!canChoose}>
            {m.shell.useFolder}
          </Button>
        </DialogFooter>
      </form>
    </div>
  );
}

function FolderPicker({ open, onOpenChange, ...panel }: FolderPickerProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-lg"
        onOpenAutoFocus={(event) => {
          const first = event.currentTarget instanceof HTMLElement ? event.currentTarget.querySelector<HTMLElement>('ul[data-slot="folder-list"] button') : null;
          if (first === null) return;
          event.preventDefault();
          first.focus();
        }}
      >
        <FolderPickerPanel
          {...panel}
          onCancel={() => {
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

export { FolderPicker, type FolderPickerProps };
