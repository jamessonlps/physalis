import { m } from '@physalis/i18n';

import { Switch } from '#components/switch';
import { BRAIN_ABILITY_HELP, BRAIN_ABILITY_LABEL, type BrainAbilityItem } from '#lib/ai-settings';

export function BrainAbilityRow({
  ability,
  saving,
  error,
  onToggle,
}: {
  ability: BrainAbilityItem;
  saving: boolean;
  error: string | undefined;
  onToggle: (enabled: boolean) => void;
}) {
  const id = `ai-brain-ability-${ability.group}`;
  return (
    <li data-slot="ai-brain-ability" data-group={ability.group} className="flex flex-col gap-1 rounded-lg border border-border bg-card p-4">
      <div className="flex items-start gap-3">
        <Switch id={id} checked={ability.enabled} disabled={saving} aria-busy={saving} onCheckedChange={onToggle} />
        <label htmlFor={id} className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 text-sm">
          <span className="font-semibold text-foreground">{BRAIN_ABILITY_LABEL[ability.group]}</span>
          <span className="text-xs text-muted-foreground">{BRAIN_ABILITY_HELP[ability.group]}</span>
        </label>
        {saving ? <span className="shrink-0 text-xs text-muted-foreground">{m.aiSettings.saving}</span> : null}
      </div>
      {error === undefined ? null : (
        <p role="alert" className="pl-12 text-xs font-semibold text-destructive">
          {error}
        </p>
      )}
    </li>
  );
}
