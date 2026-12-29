import { describe, expect, it } from 'vitest';
import {
  BRAIN_ABILITY_GROUPS,
  BRAIN_ABILITY_KEYS,
  BRAIN_ABILITY_OFF,
  BrainAbilities,
  DEFAULT_BRAIN_ABILITIES,
  DomainError,
  ListAiProvidersOutput,
  SET_BRAIN_ABILITY_OPERATION,
  SetBrainAbilityInput,
  SetBrainAbilityResponse,
  forbidden,
} from './index.ts';

describe('Brain abilities contract', () => {
  it('[contracts:brain-abilities] the five groups in order, each with its camelCase key, all on by default', () => {
    expect(BRAIN_ABILITY_GROUPS).toEqual(['edit_tasks', 'attach_files', 'edit_docs', 'archive_docs', 'structure']);
    expect(BRAIN_ABILITY_GROUPS.map((group) => BRAIN_ABILITY_KEYS[group])).toEqual(['editTasks', 'attachFiles', 'editDocs', 'archiveDocs', 'structure']);
    expect(DEFAULT_BRAIN_ABILITIES).toEqual({ editTasks: true, attachFiles: true, editDocs: true, archiveDocs: true, structure: true });
    expect(Object.keys(DEFAULT_BRAIN_ABILITIES)).toEqual(BRAIN_ABILITY_GROUPS.map((group) => BRAIN_ABILITY_KEYS[group]));
    expect(SET_BRAIN_ABILITY_OPERATION).toBe('set_brain_ability');
    expect(BRAIN_ABILITY_OFF).toBe('brain_ability_off');
  });

  it('[contracts:brain-abilities] the abilities are strict: every group, a boolean each, nothing else', () => {
    expect(BrainAbilities.parse(DEFAULT_BRAIN_ABILITIES)).toEqual(DEFAULT_BRAIN_ABILITIES);
    expect(BrainAbilities.safeParse({ ...DEFAULT_BRAIN_ABILITIES, structure: 'sim' }).success).toBe(false);
    expect(BrainAbilities.safeParse({ ...DEFAULT_BRAIN_ABILITIES, renameSpaces: true }).success).toBe(false);
    expect(BrainAbilities.safeParse({ ...DEFAULT_BRAIN_ABILITIES, editTasks: undefined }).success).toBe(false);
    const off = { ...DEFAULT_BRAIN_ABILITIES, structure: false };
    expect(SetBrainAbilityResponse.parse({ brainAbilities: off })).toEqual({ brainAbilities: off });
    expect(SetBrainAbilityResponse.safeParse({ brainAbilities: off, revision: 1 }).success).toBe(false);
  });

  it('[contracts:brain-abilities] the PUT body takes one known group and a boolean', () => {
    expect(SetBrainAbilityInput.parse({ group: 'structure', enabled: false })).toEqual({ group: 'structure', enabled: false });
    expect(SetBrainAbilityInput.safeParse({ group: 'rename', enabled: false }).success).toBe(false);
    expect(SetBrainAbilityInput.safeParse({ group: 'structure', enabled: 'false' }).success).toBe(false);
    expect(SetBrainAbilityInput.safeParse({ group: 'structure' }).success).toBe(false);
    expect(SetBrainAbilityInput.safeParse({ group: 'structure', enabled: true, extra: 1 }).success).toBe(false);
  });

  it('[contracts:brain-abilities] forbidden carries the code only when given, and only brain_ability_off', () => {
    expect(forbidden()).toEqual({ kind: 'forbidden' });
    expect(forbidden(BRAIN_ABILITY_OFF)).toEqual({ kind: 'forbidden', code: 'brain_ability_off' });
    expect(DomainError.parse(forbidden(BRAIN_ABILITY_OFF))).toEqual({ kind: 'forbidden', code: 'brain_ability_off' });
    expect(DomainError.safeParse({ kind: 'forbidden', code: 'other' }).success).toBe(false);
  });

  it('[contracts:brain-abilities] the provider list carries brainAbilities and refuses it absent or with an extra key', () => {
    const list = {
      providers: [],
      mode: 'auto',
      secretsKey: 'missing',
      appModels: { cloud: { ref: null, source: null }, local: { ref: null, source: null } },
      brainAbilities: { ...DEFAULT_BRAIN_ABILITIES, editDocs: false },
    };
    expect(ListAiProvidersOutput.parse(list).brainAbilities.editDocs).toBe(false);
    expect(ListAiProvidersOutput.safeParse({ ...list, brainAbilities: undefined }).success).toBe(false);
    expect(ListAiProvidersOutput.safeParse({ ...list, brainAbilities: { ...list.brainAbilities, extra: true } }).success).toBe(false);
  });
});
