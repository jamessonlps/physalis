import { describe, expect, it } from 'vitest';

import { BRAIN_ABILITY_GROUPS, BRAIN_ABILITY_HELP, BRAIN_ABILITY_LABEL } from './ai-settings';

describe('[ui:brain-abilities-texts] the groups of what the Brain can do', () => {
  it('[ui:brain-abilities-texts] the five labels and helps, in the order of the groups, none starting with "Local only"', () => {
    expect(BRAIN_ABILITY_GROUPS).toEqual(['edit_tasks', 'attach_files', 'edit_docs', 'archive_docs', 'structure']);
    expect(BRAIN_ABILITY_GROUPS.map((group) => BRAIN_ABILITY_LABEL[group])).toEqual([
      'Edit tasks',
      'Attach files to tasks',
      'Edit docs',
      'Archive and delete docs',
      'Create and move folders, lists, and docs',
    ]);
    for (const group of BRAIN_ABILITY_GROUPS) {
      expect(BRAIN_ABILITY_LABEL[group].startsWith('Local only')).toBe(false);
      expect(BRAIN_ABILITY_HELP[group].startsWith('Local only')).toBe(false);
      expect(BRAIN_ABILITY_HELP[group].endsWith('.')).toBe(true);
    }
  });

  it('[ui:brain-abilities-texts] the help of the structure group says what it does and that it never touches the spaces kept on this computer', () => {
    expect(BRAIN_ABILITY_HELP.structure).toBe('Create folders and lists, move folders, lists, and docs, and reorder spaces. Never touches spaces that stay local only.');
    expect(BRAIN_ABILITY_HELP.archive_docs).toContain('Only you can delete permanently.');
  });
});
