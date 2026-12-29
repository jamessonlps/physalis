import { forceLocale } from '@physalis/i18n/testing';
import { describe, expect, it } from 'vitest';

forceLocale('en');
const { MOVE_FAILED_TITLE, MOVE_UNDO_LABEL, MOVE_UNDONE_TEXT, moveFailureText, moveRefusalText, moveToastText } = await import('./structure-move.ts');

describe('[i18n:shell-en] the texts of moving the structure', () => {
  it('[i18n:shell-en] the toast, its undo and the failure', () => {
    expect([MOVE_UNDO_LABEL, MOVE_UNDONE_TEXT, MOVE_FAILED_TITLE]).toEqual(['Undo', 'Move undone', "Couldn't move"]);
    expect(moveFailureText(null)).toBe('Nothing was moved. Try again.');
    expect(moveFailureText('abc')).toBe('Nothing was moved. Try again. Trace ID: abc');
    expect(moveRefusalText('folder_cycle')).toBe("A folder can't go into itself or into a folder inside it.");
  });

  it('[i18n:shell-en] a move says where the node went, or only that it was reordered', () => {
    expect(moveToastText('space', null)).toBe('Space reordered');
    expect([moveToastText('folder', null), moveToastText('folder', 'Home')]).toEqual(['Folder reordered', 'Folder moved']);
    expect([moveToastText('list', null), moveToastText('list', 'Home')]).toEqual(['List reordered', 'List moved to Home']);
    expect([moveToastText('doc', null), moveToastText('doc', 'Home')]).toEqual(['Doc reordered', 'Doc moved to Home']);
  });
});
