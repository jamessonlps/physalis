import {
  AI_CREDENTIAL_PROVIDERS,
  AiCredentialProvider,
  type AiAppModelSlots,
  type AiCredentialInfo,
  type AiModelSlot,
  type AiProviderId,
  type AiProviderKind,
  type AiStoredCredential,
  type AiStoredModel,
  type AiWorkspaceConfig,
} from '@physalis/contracts';
import { CATALOG, defaultChatModel } from './catalog.ts';
import { appModelRef, type AiAppModelRef, type AiEnv, type AiMode } from './env.ts';

const ENV_FIELD = {
  anthropic: 'anthropicApiKey',
  openai: 'openaiApiKey',
  google: 'googleApiKey',
  ollama: 'ollamaBaseUrl',
} as const satisfies Record<AiCredentialProvider, keyof AiEnv>;

export interface EffectiveAiEnv {
  readonly env: AiEnv;
  readonly unreadable: readonly AiCredentialProvider[];
}

const FAKE_PROVIDERS: readonly AiProviderId[] = ['fake', 'fake_local'];

export function defaultCloudModel(mode: AiMode, available: (provider: AiProviderId) => boolean): AiAppModelRef | null {
  for (const provider of CATALOG) {
    const model = defaultChatModel(provider);
    if (model !== undefined && provider.kind === 'cloud' && FAKE_PROVIDERS.includes(provider.id) === (mode === 'fake') && available(provider.id)) {
      return { provider: provider.id, model: model.id };
    }
  }
  return null;
}

function availableIn(env: AiEnv): (provider: AiProviderId) => boolean {
  return (provider) => {
    const credential = AiCredentialProvider.safeParse(provider);
    return credential.success ? env[ENV_FIELD[credential.data]] !== undefined : env.provider === 'fake';
  };
}

function workspaceModel(env: AiEnv, kind: AiProviderKind, stored: AiStoredModel | null): AiAppModelRef | null {
  if (stored === null) return null;
  return appModelRef(kind, env.provider)(`${stored.provider}/${stored.model}`) ?? null;
}

export function appModelAvailable(env: AiEnv, kind: AiProviderKind, ref: AiStoredModel): boolean {
  return workspaceModel(env, kind, ref) !== null;
}

export function effectiveAiEnv(env: AiEnv, config: AiWorkspaceConfig): EffectiveAiEnv {
  const app = {
    cloud: workspaceModel(env, 'cloud', config.appModels.cloud) ?? env.app.cloud,
    local: workspaceModel(env, 'local', config.appModels.local) ?? env.app.local,
  };
  if (env.provider === 'fake') return { env: { ...env, app }, unreadable: [] };
  const values: Record<AiCredentialProvider, string | undefined> = { anthropic: undefined, openai: undefined, google: undefined, ollama: undefined };
  const unreadable: AiCredentialProvider[] = [];
  for (const provider of AI_CREDENTIAL_PROVIDERS) {
    const stored = config.credentials[provider];
    if (stored === undefined) values[provider] = env[ENV_FIELD[provider]];
    else if (stored.state === 'ok') values[provider] = stored.secret.reveal();
    else unreadable.push(provider);
  }
  return {
    env: { ...env, anthropicApiKey: values.anthropic, openaiApiKey: values.openai, googleApiKey: values.google, ollamaBaseUrl: values.ollama, app },
    unreadable,
  };
}

export function credentialInfo(env: AiEnv, provider: AiCredentialProvider, stored: Pick<AiStoredCredential, 'state' | 'setAt'> | undefined): AiCredentialInfo {
  const kind = provider === 'ollama' ? 'url' : 'key';
  if (stored !== undefined) return { kind, state: stored.state === 'ok' ? 'configured' : 'unreadable', source: 'workspace', setAt: stored.setAt };
  if (env[ENV_FIELD[provider]] !== undefined) return { kind, state: 'configured', source: 'environment', setAt: null };
  return { kind, state: 'missing', source: null, setAt: null };
}

function slot(env: AiEnv, kind: AiProviderKind, stored: AiStoredModel | null, fallback: AiAppModelRef | null): AiModelSlot {
  const chosen = workspaceModel(env, kind, stored);
  if (chosen !== null) return { ref: chosen, source: 'workspace' };
  const fromEnv = env.app[kind];
  if (fromEnv !== null) return { ref: fromEnv, source: 'environment' };
  return fallback === null ? { ref: null, source: null } : { ref: fallback, source: 'default' };
}

export function appModelSlots(env: AiEnv, config: AiWorkspaceConfig): AiAppModelSlots {
  const effective = effectiveAiEnv(env, config).env;
  const local = slot(env, 'local', config.appModels.local, null);
  const fallback = local.ref === null ? defaultCloudModel(env.provider, availableIn(effective)) : null;
  return { cloud: slot(env, 'cloud', config.appModels.cloud, fallback), local };
}

export interface AiSettingsDescription {
  readonly mode: AiEnv['provider'];
  readonly secretsKey: AiWorkspaceConfig['secretsKey'];
  readonly credentials: Readonly<Record<AiCredentialProvider, AiCredentialInfo>>;
  readonly appModels: AiAppModelSlots;
}

export function describeAiSettings(env: AiEnv, config: AiWorkspaceConfig): AiSettingsDescription {
  return {
    mode: env.provider,
    secretsKey: config.secretsKey,
    credentials: {
      anthropic: credentialInfo(env, 'anthropic', config.credentials.anthropic),
      openai: credentialInfo(env, 'openai', config.credentials.openai),
      google: credentialInfo(env, 'google', config.credentials.google),
      ollama: credentialInfo(env, 'ollama', config.credentials.ollama),
    },
    appModels: appModelSlots(env, config),
  };
}
