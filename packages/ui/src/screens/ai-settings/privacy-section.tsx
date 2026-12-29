import { m } from '@physalis/i18n';
import { ShieldCheckIcon } from 'lucide-react';
import { useState } from 'react';

import { ConfirmDialog } from '#components/confirm-dialog';
import type { AiSpacePolicyItem } from '#lib/ai-settings';
import { Section } from '#patterns/section';

import { PolicyRow } from './policy-row';

export function PrivacySection({
  spaces,
  savingSpaceId,
  spaceErrors,
  onSetLocalOnly,
}: {
  spaces: AiSpacePolicyItem[];
  savingSpaceId: string | null;
  spaceErrors: Readonly<Record<string, string>>;
  onSetLocalOnly: (spaceId: string, localOnly: boolean) => void;
}) {
  const [releasing, setReleasing] = useState<AiSpacePolicyItem | null>(null);
  return (
    <Section title={m.aiSettings.privacyTitle} hint={m.aiSettings.privacyHint}>
      <div className="flex flex-col gap-3">
        <p className="flex items-start gap-1.5 text-sm text-muted-foreground">
          <ShieldCheckIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          {m.aiSettings.privacyIntro}
        </p>
        {spaces.length === 0 ? (
          <p className="text-sm text-muted-foreground">{m.aiSettings.noSpaces}</p>
        ) : (
          <ul aria-label={m.aiSettings.spacesList} className="flex flex-col gap-2">
            {spaces.map((space) => (
              <PolicyRow
                key={space.spaceId}
                space={space}
                saving={savingSpaceId === space.spaceId}
                error={spaceErrors[space.spaceId]}
                onToggle={(localOnly) => {
                  if (localOnly) onSetLocalOnly(space.spaceId, true);
                  else setReleasing(space);
                }}
              />
            ))}
          </ul>
        )}
      </div>

      <ConfirmDialog
        open={releasing !== null}
        onOpenChange={(next) => {
          if (!next) setReleasing(null);
        }}
        title={releasing ? m.aiSettings.allowCloudSpace({ name: releasing.name }) : m.aiSettings.allowCloudThisSpace}
        description={m.aiSettings.allowCloudText}
        confirmLabel={m.aiSettings.allow}
        cancelLabel={m.aiSettings.keepLocalOnly}
        onConfirm={() => {
          if (releasing) onSetLocalOnly(releasing.spaceId, false);
          setReleasing(null);
        }}
      />
    </Section>
  );
}
