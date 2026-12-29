import { m } from '@physalis/i18n';
import { useState } from 'react';

import { Button } from '#components/button';
import {
  aiModelChoiceGroups,
  aiModelChoiceKey,
  aiModelSelection,
  sameAiModelRef,
  type AiModelRefItem,
  type AiModelSlotItem,
  type AiProviderItem,
} from '#lib/ai-settings';
import { Section } from '#patterns/section';

import { ModelSelect } from './model-select';

export function ModelsSection({
  appModels,
  providers,
  saving,
  error,
  onSave,
}: {
  appModels: { cloud: AiModelSlotItem; local: AiModelSlotItem };
  providers: AiProviderItem[];
  saving: boolean;
  error: string | null;
  onSave: ((models: { cloud: AiModelRefItem | null; local: AiModelRefItem | null }) => void) | undefined;
}) {
  const saved = { cloud: aiModelSelection(appModels.cloud), local: aiModelSelection(appModels.local) };
  const [cloud, setCloud] = useState(aiModelChoiceKey(saved.cloud));
  const [local, setLocal] = useState(aiModelChoiceKey(saved.local));
  const refOf = (slot: AiModelSlotItem, key: string): AiModelRefItem | null =>
    aiModelChoiceGroups(slot, providers)
      .flatMap((group) => group.choices)
      .find((choice) => choice.key === key)?.ref ?? null;
  const next = { cloud: refOf(appModels.cloud, cloud), local: refOf(appModels.local, local) };
  const changed = !sameAiModelRef(next.cloud, saved.cloud) || !sameAiModelRef(next.local, saved.local);
  return (
    <Section title={m.aiSettings.modelsTitle} hint={m.aiSettings.modelsHint}>
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (changed && onSave) onSave(next);
        }}
      >
        <p className="text-sm text-muted-foreground">{m.aiSettings.modelsIntro}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <ModelSelect
            label={m.aiSettings.cloudLabel}
            slot={appModels.cloud}
            providers={providers}
            value={cloud}
            disabled={onSave === undefined || saving}
            onChange={setCloud}
          />
          <ModelSelect
            label={m.aiSettings.localLabel}
            slot={appModels.local}
            providers={providers}
            value={local}
            disabled={onSave === undefined || saving}
            onChange={setLocal}
          />
        </div>
        <p className="text-xs text-muted-foreground">{m.aiSettings.modelsNote}</p>
        {error === null ? null : (
          <p role="alert" className="text-xs font-semibold text-destructive">
            {error}
          </p>
        )}
        {onSave === undefined ? null : (
          <div>
            <Button type="submit" loading={saving} disabled={!changed}>
              {m.aiSettings.saveModels}
            </Button>
          </div>
        )}
      </form>
    </Section>
  );
}
