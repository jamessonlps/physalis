import { m } from '@physalis/i18n';
import { BotIcon } from 'lucide-react';

import type { BrainAbilityGroup, BrainAbilityItem } from '#lib/ai-settings';
import { Section } from '#patterns/section';

import { BrainAbilityRow } from './brain-ability-row';

export function BrainSection({
  abilities,
  savingGroup,
  errors,
  onSetAbility,
}: {
  abilities: BrainAbilityItem[];
  savingGroup: BrainAbilityGroup | null;
  errors: Readonly<Partial<Record<BrainAbilityGroup, string>>>;
  onSetAbility: (group: BrainAbilityGroup, enabled: boolean) => void;
}) {
  return (
    <Section title={m.aiSettings.brainTitle} hint={m.aiSettings.brainHint}>
      <div className="flex flex-col gap-3">
        <p className="flex items-start gap-1.5 text-sm text-muted-foreground">
          <BotIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          {m.aiSettings.brainIntro}
        </p>
        <ul aria-label={m.aiSettings.brainList} className="flex flex-col gap-2">
          {abilities.map((ability) => (
            <BrainAbilityRow
              key={ability.group}
              ability={ability}
              saving={savingGroup === ability.group}
              error={errors[ability.group]}
              onToggle={(enabled) => {
                onSetAbility(ability.group, enabled);
              }}
            />
          ))}
        </ul>
      </div>
    </Section>
  );
}
