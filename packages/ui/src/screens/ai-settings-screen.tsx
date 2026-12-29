import { m } from '@physalis/i18n';
import type { ReactNode } from 'react';

import { Button } from '#components/button';
import { RichMessage } from '#components/rich-message';
import { Skeleton } from '#components/skeleton';
import { EmptyState } from '#domain/empty-state';
import {
  aiModelChoiceKey,
  aiModelSelection,
  type AiModelRefItem,
  type AiModelSlotItem,
  type AiProviderItem,
  type AiSpacePolicyItem,
  type BrainAbilityGroup,
  type BrainAbilityItem,
} from '#lib/ai-settings';
import type { ScreenState } from '#lib/domain';
import { Callout } from '#patterns/callout';
import { HelpCode, useHelpOpen } from '#patterns/help-sheet';
import { SettingsLayout } from '#patterns/settings-layout';

import { AiHelpSheet } from './ai-settings/ai-help-sheet';
import { BrainSection } from './ai-settings/brain-section';
import { ModelsSection } from './ai-settings/models-section';
import { PrivacySection } from './ai-settings/privacy-section';
import { ProvidersSection } from './ai-settings/providers-section';

const CODE_MARK = { code: (children: ReactNode) => <HelpCode>{children}</HelpCode> };

export interface AiSettingsScreenProps {
  state: ScreenState;
  /** The providers registered on the server, with today's spending; null while loading or if the read failed. */
  providers: AiProviderItem[] | null;
  /** The spaces and the privacy policy of each one; null while loading or if the read failed. */
  spaces: AiSpacePolicyItem[] | null;
  /** The space whose policy is being saved. */
  savingSpaceId?: string | null;
  /** Why a space's policy was not saved, as a sentence, by space id. */
  spaceErrors?: Readonly<Record<string, string>>;
  /** Turns on ("Local only") or off a space's policy. Turning it off asks for confirmation first. */
  onSetLocalOnly: (spaceId: string, localOnly: boolean) => void;
  onRetry?: () => void;
  /** `fake` when the server runs with the test providers (fixed responses); the screen shows a notice. */
  mode?: 'auto' | 'fake';
  /** The server has no secrets key: keys cannot be stored, only the existing ones can be removed. */
  secretsKeyMissing?: boolean;
  /** The model for the AI actions, in the cloud and local; without it, the models section does not appear. */
  appModels?: { cloud: AiModelSlotItem; local: AiModelSlotItem };
  /** The provider whose key is being saved or removed. */
  savingProviderId?: string | null;
  /** Why a provider's key was not saved, as a sentence, by provider id. */
  providerErrors?: Readonly<Record<string, string>>;
  savingModels?: boolean;
  modelsError?: string | null;
  /** Saves the key (or the address, for Ollama) of a provider. The value only passes through here, on submit. */
  onSaveCredential?: (providerId: string, secret: string) => void;
  /** Removes a provider's stored key, after confirmation. */
  onRemoveCredential?: (providerId: string) => void;
  /** Saves the model for the AI actions; `null` goes back to the server default. */
  onSaveAppModels?: (models: { cloud: AiModelRefItem | null; local: AiModelRefItem | null }) => void;
  /** What the Brain can do in the chat, one switch per group; without it (or without `onSetBrainAbility`), the section does not appear. */
  brainAbilities?: BrainAbilityItem[];
  /** The group whose switch is being saved. */
  savingBrainGroup?: BrainAbilityGroup | null;
  /** Why a group was not saved, as a sentence, by group. */
  brainErrors?: Readonly<Partial<Record<BrainAbilityGroup, string>>>;
  /** Turns a group of what the Brain can do on or off. */
  onSetBrainAbility?: (group: BrainAbilityGroup, enabled: boolean) => void;
  /** Opens the "How it works" panel from outside, as in the screens mounted for the stories. Without this, the screen manages the panel itself. */
  helpOpen?: boolean;
  onHelpOpenChange?: (open: boolean) => void;
}

export function AiSettingsScreen({
  state,
  providers,
  spaces,
  savingSpaceId = null,
  spaceErrors = {},
  onSetLocalOnly,
  onRetry,
  mode = 'auto',
  secretsKeyMissing = false,
  appModels,
  savingProviderId = null,
  providerErrors = {},
  savingModels = false,
  modelsError = null,
  onSaveCredential,
  onRemoveCredential,
  onSaveAppModels,
  brainAbilities,
  savingBrainGroup = null,
  brainErrors = {},
  onSetBrainAbility,
  helpOpen: helpOpenProp,
  onHelpOpenChange,
}: AiSettingsScreenProps) {
  const [helpOpen, setHelpOpen] = useHelpOpen(helpOpenProp, onHelpOpenChange);
  const failed = state === 'error' || (state === 'ready' && (providers === null || spaces === null));
  return (
    <SettingsLayout
      section="ai"
      description={m.aiSettings.description}
      actions={<AiHelpSheet open={helpOpen} onOpenChange={setHelpOpen} />}
      busy={state === 'loading'}
    >
      {state === 'loading' ? (
        <div aria-busy className="flex flex-col gap-4">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-44 w-full" />
          <Skeleton className="h-44 w-full" />
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-16 w-full" />
          <span className="sr-only">{m.aiSettings.loadingStatus}</span>
        </div>
      ) : null}

      {failed ? (
        <EmptyState
          kind="error"
          title={m.aiSettings.failedTitle}
          description={m.aiSettings.failedDescription}
          action={
            onRetry ? (
              <Button variant="outline" onClick={onRetry}>
                {m.common.tryAgain}
              </Button>
            ) : null
          }
        />
      ) : null}

      {state === 'ready' && providers !== null && spaces !== null ? (
        <>
          {mode === 'fake' ? (
            <Callout tone="info" title={m.aiSettings.fakeTitle}>
              <RichMessage text={m.aiSettings.fakeDescription} marks={CODE_MARK} />
            </Callout>
          ) : null}
          {secretsKeyMissing ? (
            <Callout tone="warning" title={m.aiSettings.secretsTitle}>
              <RichMessage text={m.aiSettings.secretsDescription} marks={CODE_MARK} />
            </Callout>
          ) : null}
          {appModels ? <ModelsSection key={`${aiModelChoiceKey(aiModelSelection(appModels.cloud))}|${aiModelChoiceKey(aiModelSelection(appModels.local))}`} appModels={appModels} providers={providers} saving={savingModels} error={modelsError} onSave={onSaveAppModels} /> : null}
          <ProvidersSection
            providers={providers}
            savingProviderId={savingProviderId}
            providerErrors={providerErrors}
            secretsKeyMissing={secretsKeyMissing}
            onSaveCredential={onSaveCredential}
            onRemoveCredential={onRemoveCredential}
          />
          <PrivacySection spaces={spaces} savingSpaceId={savingSpaceId} spaceErrors={spaceErrors} onSetLocalOnly={onSetLocalOnly} />
          {brainAbilities && onSetBrainAbility ? <BrainSection abilities={brainAbilities} savingGroup={savingBrainGroup} errors={brainErrors} onSetAbility={onSetBrainAbility} /> : null}
        </>
      ) : null}
    </SettingsLayout>
  );
}
