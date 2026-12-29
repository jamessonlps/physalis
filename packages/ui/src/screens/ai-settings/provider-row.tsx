import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { CloudIcon, HardDriveIcon, type LucideIcon } from 'lucide-react';

import { Progress } from '#components/progress';
import {
  AI_PROVIDER_KIND_LABEL,
  aiBudgetExhausted,
  aiBudgetSummary,
  aiBudgetTone,
  aiBudgetUsedRatio,
  type AiProviderItem,
  type AiProviderKind,
} from '#lib/ai-settings';

import { Availability } from './availability';
import { CredentialBlock } from './credential-block';

const KIND_ICON: Record<AiProviderKind, LucideIcon> = { cloud: CloudIcon, local: HardDriveIcon };

export function ProviderRow({
  provider,
  saving,
  error,
  secretsKeyMissing,
  onSaveCredential,
  onRemoveCredential,
}: {
  provider: AiProviderItem;
  saving: boolean;
  error: string | undefined;
  secretsKeyMissing: boolean;
  onSaveCredential: ((providerId: string, secret: string) => void) | undefined;
  onRemoveCredential: ((providerId: string) => void) | undefined;
}) {
  const { budget } = provider;
  const KindIcon = KIND_ICON[provider.kind];
  const exhausted = aiBudgetExhausted(budget);
  const chatModels = provider.models.filter((model) => model.purpose === 'chat');
  const embeddingModels = provider.models.filter((model) => model.purpose === 'embedding');
  return (
    <li data-slot="ai-provider" data-provider={provider.id} className="@container flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="text-base font-bold text-foreground">{provider.name}</h3>
        <span className="inline-flex h-6 items-center gap-1.5 rounded-sm bg-secondary px-2 text-xs font-bold text-secondary-foreground">
          <KindIcon aria-hidden className="size-3.5" />
          {AI_PROVIDER_KIND_LABEL[provider.kind]}
        </span>
      </div>
      <Availability provider={provider} />

      {provider.credential ? (
        <CredentialBlock
          provider={provider}
          credential={provider.credential}
          saving={saving}
          error={error}
          secretsKeyMissing={secretsKeyMissing}
          onSave={
            onSaveCredential
              ? (secret) => {
                  onSaveCredential(provider.id, secret);
                }
              : undefined
          }
          onRemove={
            onRemoveCredential
              ? () => {
                  onRemoveCredential(provider.id);
                }
              : undefined
          }
        />
      ) : null}

      {provider.models.length > 0 ? (
        <dl className={cn('grid gap-x-6 gap-y-2', chatModels.length > 0 && embeddingModels.length > 0 && '@2xl:grid-cols-2')}>
          {[
            { key: 'chat', label: m.aiSettings.chatGroup, models: chatModels },
            { key: 'embedding', label: m.aiSettings.searchGroup, models: embeddingModels },
          ]
            .filter((group) => group.models.length > 0)
            .map((group) => (
              <div key={group.key} className="flex min-w-0 flex-col gap-1">
                <dt className="text-xs font-semibold text-muted-foreground">{group.label}</dt>
                <dd>
                  <ul className="flex flex-col gap-0.5 text-sm">
                    {group.models.map((model) => (
                      <li key={model.id} className="flex flex-col">
                        <span className="font-semibold text-foreground">{model.name}</span>
                        <span className="text-xs text-muted-foreground">{model.description}</span>
                      </li>
                    ))}
                  </ul>
                </dd>
              </div>
            ))}
        </dl>
      ) : null}

      <div className="flex flex-col gap-1.5 border-t border-border pt-3">
        <Progress aria-label={m.aiSettings.budgetLabel({ name: provider.name })} value={aiBudgetUsedRatio(budget) * 100} tone={aiBudgetTone(budget)} />
        <p className="text-sm text-foreground">{aiBudgetSummary(budget)}</p>
        {budget.inFlight > 0 ? (
          <p className="text-xs text-muted-foreground">{m.aiSettings.inFlight({ count: budget.inFlight, max: String(budget.maxInFlight) })}</p>
        ) : null}
        {exhausted ? (
          <p role="status" className="text-xs font-semibold text-destructive">
            {m.aiSettings.limitReached}
          </p>
        ) : null}
      </div>
    </li>
  );
}
