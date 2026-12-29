import { m } from '@physalis/i18n';
import { Plate, PlateContent } from 'platejs/react';
import { useCallback, useMemo, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react';
import type { Doc } from 'yjs';

import { Skeleton } from '#components/skeleton';
import type { DocMentionCandidate } from '#lib/doc-block-editor';

import { BlockMenu } from './block-menu';
import { settlePicker, type PickerKind, type PickerOutcome, type PickerState } from './block-menu-state';
import { opensBlockMenu } from './catalog';
import { activeBlockKind, blockMenuFacts, indentBlock, outdentBlock } from './commands';
import { DOC_EDITOR_COMPONENTS, DocEditorCallbacksContext } from './components';
import { connectDocBlockEditor, createDocBlockEditor, disconnectDocBlockEditor, isDocBlockEditorConnected } from './editor';
import { renderListBelowNodes } from './list';
import { MentionPicker, type MentionPickerAnchor } from './mention-picker';
import { DocBlockToolbar } from './toolbar';

export const DOC_EDITOR_PLACEHOLDER = m.docs.editorPlaceholder;

export interface DocBlockEditorProps {
  ydoc: Doc;
  label: string;
  status: ReactNode;
  mentionCandidates?: readonly DocMentionCandidate[] | undefined;
  onMentionQueryChange?: ((query: string) => void) | undefined;
  onOpenTask?: ((ref: string) => void) | undefined;
  onOpenDoc?: ((ref: string) => void) | undefined;
}

function caretPoint(field: HTMLElement): MentionPickerAnchor {
  const selection = window.getSelection();
  const rect = selection && selection.rangeCount > 0 ? selection.getRangeAt(0).getBoundingClientRect() : null;
  if (rect && (rect.width > 0 || rect.height > 0)) return { x: rect.left, y: rect.bottom };
  const box = field.getBoundingClientRect();
  return { x: box.left, y: box.top + 32 };
}

export function DocBlockEditor({
  ydoc,
  label,
  status,
  mentionCandidates = [],
  onMentionQueryChange,
  onOpenTask,
  onOpenDoc,
}: DocBlockEditorProps) {
  const editor = useMemo(
    () =>
      createDocBlockEditor({
        ydoc,
        connect: false,
        view: { components: DOC_EDITOR_COMPONENTS, listBelowNodes: renderListBelowNodes },
      }),
    [ydoc],
  );
  const [picker, setPicker] = useState<PickerState | null>(null);

  const connected = useSyncExternalStore(
    useCallback(
      (notify: () => void) => {
        connectDocBlockEditor(editor);
        notify();
        return () => {
          disconnectDocBlockEditor(editor);
        };
      },
      [editor],
    ),
    () => isDocBlockEditorConnected(editor),
    () => false,
  );

  const callbacks = useMemo(() => ({ onOpenTask, onOpenDoc }), [onOpenTask, onOpenDoc]);

  function openPicker(kind: PickerKind, anchor: MentionPickerAnchor, fromKey: boolean) {
    if (!editor.selection) editor.tf.select(editor.api.end([]));
    editor.tf.blur();
    setPicker({ kind, anchor, fromKey });
  }

  function closePicker(outcome: PickerOutcome) {
    const open = picker;
    if (!open) return;
    setPicker(null);
    const selection = editor.selection;
    const toMention = outcome.type === 'block' && outcome.entry.action.kind === 'mention';
    if (!toMention) editor.tf.focus();
    const next = settlePicker(editor, open, outcome, selection);
    if (next) setPicker({ kind: next, anchor: open.anchor, fromKey: false });
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Tab' && !event.defaultPrevented) {
      if (event.shiftKey ? outdentBlock(editor) : indentBlock(editor)) event.preventDefault();
      return;
    }
    if (event.key === '@' && !event.metaKey && !event.defaultPrevented && activeBlockKind(editor) !== 'code') {
      event.preventDefault();
      openPicker('mention', caretPoint(event.currentTarget), true);
      return;
    }
    if (!event.defaultPrevented && !event.nativeEvent.isComposing && opensBlockMenu(blockMenuFacts(editor, event))) {
      event.preventDefault();
      openPicker('blocks', caretPoint(event.currentTarget), true);
    }
  }

  if (!connected) return <EditorSkeleton />;

  return (
    <DocEditorCallbacksContext.Provider value={callbacks}>
      <div data-slot="doc-block-editor" className="flex flex-col gap-3">
        <Plate editor={editor}>
          <DocBlockToolbar
            status={status}
            onMention={(anchor) => {
              openPicker('mention', anchor, false);
            }}
            onInsertBlock={(anchor) => {
              openPicker('blocks', anchor, false);
            }}
          />
          <PlateContent
            aria-label={label}
            placeholder={DOC_EDITOR_PLACEHOLDER}
            spellCheck
            className="prose-doc min-h-48 px-1 py-2 outline-hidden"
            onKeyDown={onKeyDown}
          />
          <MentionPicker
            anchor={picker?.kind === 'mention' ? picker.anchor : null}
            candidates={mentionCandidates}
            onQueryChange={onMentionQueryChange}
            onSelect={(ref) => {
              closePicker({ type: 'mention', ref });
            }}
            onCancel={() => {
              closePicker({ type: 'cancel', typed: '' });
            }}
          />
          <BlockMenu
            anchor={picker?.kind === 'blocks' ? picker.anchor : null}
            onSelect={(entry) => {
              closePicker({ type: 'block', entry });
            }}
            onCancel={(typed) => {
              closePicker({ type: 'cancel', typed });
            }}
          />
        </Plate>
      </div>
    </DocEditorCallbacksContext.Provider>
  );
}

function EditorSkeleton() {
  return (
    <div aria-busy className="flex flex-col gap-3">
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-3/4" />
    </div>
  );
}
