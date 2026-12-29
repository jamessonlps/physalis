import { m } from '@physalis/i18n';
import { useEffect, type ReactNode } from 'react';

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '#components/dialog';
import { Kbd, KbdGroup } from '#components/kbd';
import { isTypingTarget } from '#lib/keyboard';

interface Shortcut {
  keys: ReactNode;
  does: string;
}

const GROUPS: { title: string; items: Shortcut[] }[] = [
  {
    title: m.shell.shortcutsAnywhere,
    items: [
      {
        keys: (
          <KbdGroup>
            <Kbd>{m.common.keyCtrl}</Kbd>
            <Kbd>K</Kbd>
          </KbdGroup>
        ),
        does: m.shell.shortcutPalette,
      },
      { keys: <Kbd>/</Kbd>, does: m.shell.shortcutSearch },
      { keys: <Kbd>C</Kbd>, does: m.shell.shortcutCapture },
      { keys: <Kbd>I</Kbd>, does: m.shell.shortcutChat },
      { keys: <Kbd>[</Kbd>, does: m.shell.shortcutSidebar },
      { keys: <Kbd>?</Kbd>, does: m.shell.shortcutHelp },
    ],
  },
  {
    title: m.shell.aiChat,
    items: [
      { keys: <Kbd>{m.common.keyEnter}</Kbd>, does: m.shell.shortcutSend },
      {
        keys: (
          <KbdGroup>
            <Kbd>{m.common.keyShift}</Kbd>
            <Kbd>{m.common.keyEnter}</Kbd>
          </KbdGroup>
        ),
        does: m.shell.shortcutNewLine,
      },
      { keys: <Kbd>{m.common.keyEsc}</Kbd>, does: m.shell.shortcutCloseChat },
    ],
  },
  {
    title: m.shell.taskPanel,
    items: [{ keys: <Kbd>{m.common.keyEsc}</Kbd>, does: m.shell.shortcutClosePanel }],
  },
  {
    title: m.shell.shortcutsEditing,
    items: [
      { keys: <Kbd>{m.common.keyEnter}</Kbd>, does: m.shell.shortcutSaveTitle },
      { keys: <Kbd>{m.common.keyEsc}</Kbd>, does: m.shell.shortcutCancelEdit },
      { keys: <Kbd>{m.shell.shortcutDateExample}</Kbd>, does: m.shell.shortcutDate },
      {
        keys: (
          <KbdGroup>
            <Kbd>{m.common.keyCtrl}</Kbd>
            <Kbd>{m.common.keyEnter}</Kbd>
          </KbdGroup>
        ),
        does: m.shell.shortcutComment,
      },
      { keys: <Kbd>#</Kbd>, does: m.shell.shortcutMention },
    ],
  },
  {
    title: m.shell.shortcutsBoard,
    items: [
      { keys: <Kbd>{m.common.keyEnter}</Kbd>, does: m.shell.shortcutOpenCard },
      { keys: <Kbd>{m.shell.keySpace}</Kbd>, does: m.shell.shortcutGrab },
      {
        keys: (
          <KbdGroup>
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            <Kbd>←</Kbd>
            <Kbd>→</Kbd>
          </KbdGroup>
        ),
        does: m.shell.shortcutMove,
      },
      { keys: <Kbd>{m.common.keyEsc}</Kbd>, does: m.shell.shortcutCancelDrag },
    ],
  },
];

interface ShortcutsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The ? key opens the dialog from any screen, outside text fields. */
  listenForShortcut?: boolean;
}

function ShortcutsDialog({ open, onOpenChange, listenForShortcut = true }: ShortcutsDialogProps) {
  useEffect(() => {
    if (!listenForShortcut) return undefined;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === '?' && !event.ctrlKey && !event.metaKey && !isTypingTarget(event.target)) {
        event.preventDefault();
        onOpenChange(true);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [listenForShortcut, onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{m.shell.shortcutsTitle}</DialogTitle>
          <DialogDescription>{m.shell.shortcutsDescription}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-5">
          {GROUPS.map((group) => (
            <section key={group.title} aria-label={group.title}>
              <h3 className="pb-1.5 text-xs font-semibold text-muted-foreground">{group.title}</h3>
              <dl className="flex flex-col border-t border-border">
                {group.items.map((item) => (
                  <div key={item.does} className="flex min-h-9 items-center gap-4 border-b border-border py-1.5">
                    <dt className="flex w-28 shrink-0">{item.keys}</dt>
                    <dd className="text-sm text-pretty text-foreground">{item.does}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export { ShortcutsDialog, type ShortcutsDialogProps };
