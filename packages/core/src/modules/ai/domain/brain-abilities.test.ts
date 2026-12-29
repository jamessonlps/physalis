import { BRAIN_ABILITY_GROUPS, DEFAULT_BRAIN_ABILITIES } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { brainAbilitiesOf, brainAbilityColumnsOf, brainAbilityOn, normalizeBrainAbilityInput, withBrainAbility } from './ai-settings.ts';

const ROW = { brainEditTasks: true, brainAttachFiles: false, brainEditDocs: true, brainArchiveDocs: false, brainStructure: true };

describe('rules of what the Brain can do', () => {
  it('[core:brain-ability-rules] the PUT body: a known group and a boolean, nothing else', () => {
    expect(normalizeBrainAbilityInput({ group: 'structure', enabled: false })).toEqual({ group: 'structure', enabled: false });
    for (const body of [{ group: 'rename', enabled: true }, { group: 'structure', enabled: 'false' }, { group: 'structure' }, { group: 'structure', enabled: true, extra: 1 }]) {
      expect(() => normalizeBrainAbilityInput(body)).toThrow(DomainFailure);
    }
  });

  it('[core:brain-ability-rules] without a row every group is on; the row maps column to group and back', () => {
    expect(brainAbilitiesOf(null)).toEqual(DEFAULT_BRAIN_ABILITIES);
    expect(brainAbilitiesOf(undefined)).toEqual(DEFAULT_BRAIN_ABILITIES);
    const abilities = brainAbilitiesOf(ROW);
    expect(abilities).toEqual({ editTasks: true, attachFiles: false, editDocs: true, archiveDocs: false, structure: true });
    expect(brainAbilityColumnsOf(abilities)).toEqual(ROW);
    expect(BRAIN_ABILITY_GROUPS.map((group) => brainAbilityOn(abilities, group))).toEqual([true, false, true, false, true]);
  });

  it('[core:brain-ability-rules] changing one group keeps the others', () => {
    for (const group of BRAIN_ABILITY_GROUPS) {
      const off = withBrainAbility(DEFAULT_BRAIN_ABILITIES, group, false);
      expect(BRAIN_ABILITY_GROUPS.map((each) => brainAbilityOn(off, each))).toEqual(BRAIN_ABILITY_GROUPS.map((each) => each !== group));
      expect(withBrainAbility(off, group, true)).toEqual(DEFAULT_BRAIN_ABILITIES);
    }
  });
});
