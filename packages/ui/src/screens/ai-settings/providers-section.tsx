import { m } from '@physalis/i18n';

import type { AiProviderItem } from '#lib/ai-settings';
import { Callout } from '#patterns/callout';
import { Section } from '#patterns/section';

import { ProviderRow } from './provider-row';

export function ProvidersSection({
  providers,
  savingProviderId,
  providerErrors,
  secretsKeyMissing,
  onSaveCredential,
  onRemoveCredential,
}: {
  providers: AiProviderItem[];
  savingProviderId: string | null;
  providerErrors: Readonly<Record<string, string>>;
  secretsKeyMissing: boolean;
  onSaveCredential: ((providerId: string, secret: string) => void) | undefined;
  onRemoveCredential: ((providerId: string) => void) | undefined;
}) {
  const anyAvailable = providers.some((provider) => provider.unavailable === null);
  const editable = providers.some((provider) => provider.credential);
  return (
    <Section title={m.aiSettings.providersTitle} hint={editable ? m.aiSettings.providersHintEditable : m.aiSettings.providersHintEnvironment}>
      <div className="flex flex-col gap-3">
        {anyAvailable ? null : (
          <Callout tone="warning" title={m.aiSettings.noProviderTitle}>
            {editable ? m.aiSettings.noProviderEditable : m.aiSettings.noProviderEnvironment}
          </Callout>
        )}
        {providers.length > 0 ? (
          <ul aria-label={m.aiSettings.providersList} className="grid gap-3 @5xl:grid-cols-2">
            {providers.map((provider) => (
              <ProviderRow
                key={provider.id}
                provider={provider}
                saving={savingProviderId === provider.id}
                error={providerErrors[provider.id]}
                secretsKeyMissing={secretsKeyMissing}
                onSaveCredential={onSaveCredential}
                onRemoveCredential={onRemoveCredential}
              />
            ))}
          </ul>
        ) : null}
        <p className="text-xs text-muted-foreground">{editable ? m.aiSettings.limitsEditable : m.aiSettings.limitsReadOnly}</p>
      </div>
    </Section>
  );
}
