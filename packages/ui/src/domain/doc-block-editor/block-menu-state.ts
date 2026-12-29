import type { TSelection } from 'platejs';
import type { PlateEditor } from 'platejs/react';

import type { DocBlockEntry } from './catalog';
import { executeBlockAction, insertDocMention } from './commands';

export type PickerKind = 'mention' | 'blocks';

export interface PickerAnchor {
  x: number;
  y: number;
}

export interface PickerState {
  kind: PickerKind;
  anchor: PickerAnchor;
  fromKey: boolean;
}

export type PickerOutcome =
  | { type: 'cancel'; typed: string }
  | { type: 'block'; entry: DocBlockEntry }
  | { type: 'mention'; ref: string };

const TRIGGER: Record<PickerKind, string> = { mention: '@', blocks: '/' };

export function settlePicker(
  editor: PlateEditor,
  picker: PickerState,
  outcome: PickerOutcome,
  selection: TSelection,
): PickerKind | null {
  if (outcome.type === 'block' && outcome.entry.action.kind === 'mention') return 'mention';
  if (selection) editor.tf.select(selection);
  switch (outcome.type) {
    case 'cancel':
      if (picker.fromKey) editor.tf.insertText(TRIGGER[picker.kind] + outcome.typed);
      return null;
    case 'mention':
      insertDocMention(editor, outcome.ref);
      return null;
    case 'block':
      executeBlockAction(editor, outcome.entry.action, () => undefined);
      return null;
    default:
      return outcome satisfies never;
  }
}
