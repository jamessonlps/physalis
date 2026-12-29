import type { AiProviderId, AiProviderKind } from '@physalis/contracts';
import { catalogProvider, isOffered } from './catalog.ts';

export type AiMode = 'fake' | 'auto';

export interface AiEnv {
  readonly provider: AiMode;
  readonly anthropicApiKey: string | undefined;
  readonly openaiApiKey: string | undefined;
  readonly googleApiKey: string | undefined;
  readonly ollamaBaseUrl: string | undefined;
  readonly anthropicBaseUrl: string | undefined;
  readonly openaiBaseUrl: string | undefined;
  readonly dailyLimitMicros: number;
  readonly limitMicros: Readonly<Record<AiProviderId, number>>;
  readonly maxInFlight: number;
  readonly maxSteps: number;
  readonly callTimeoutSeconds: number;
  readonly embedding: AiEmbeddingEnv;
  readonly app: AiAppEnv;
}

export interface AiEmbeddingModelRef {
  readonly provider: AiProviderId;
  readonly model: string;
  readonly dimension: number;
}

export interface AiEmbeddingEnv {
  readonly cloud: AiEmbeddingModelRef | null;
  readonly local: AiEmbeddingModelRef | null;
}

export interface AiAppModelRef {
  readonly provider: AiProviderId;
  readonly model: string;
}

export interface AiAppEnv {
  readonly cloud: AiAppModelRef | null;
  readonly local: AiAppModelRef | null;
}

export class AiEnvError extends Error {
  override readonly name = 'AiEnvError';
  readonly variables: readonly string[];

  constructor(variables: readonly string[]) {
    super(`invalid AI variables: ${variables.join(', ')}`);
    this.variables = variables;
  }
}

type Source = Readonly<Record<string, string | undefined>>;

const KEY_PATTERN = /^\S{1,512}$/;
const USD_PATTERN = /^(\d{1,9})(?:\.(\d{1,6}))?$/;
const INTEGER_PATTERN = /^\d{1,9}$/;

export function usdToMicros(text: string): number | undefined {
  const match = USD_PATTERN.exec(text);
  if (match === null) return undefined;
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? '').padEnd(6, '0'));
  return whole * 1_000_000 + fraction;
}

function present(source: Source, name: string): string | undefined {
  const value = source[name];
  return value === undefined || value === '' ? undefined : value;
}

function field<T>(source: Source, name: string, invalid: string[], fallback: T, parse: (value: string) => T | undefined): T {
  const value = present(source, name);
  if (value === undefined) return fallback;
  const parsed = parse(value);
  if (parsed === undefined) invalid.push(name);
  return parsed ?? fallback;
}

const integerIn = (min: number, max: number) => (value: string) => {
  if (!INTEGER_PATTERN.test(value)) return undefined;
  const number = Number(value);
  return number >= min && number <= max ? number : undefined;
};

const key = (value: string) => (KEY_PATTERN.test(value) ? value : undefined);

function httpUrl(value: string): string | undefined {
  if (!URL.canParse(value)) return undefined;
  const { protocol } = new URL(value);
  return protocol === 'http:' || protocol === 'https:' ? value : undefined;
}

const FAKE_PROVIDERS: readonly string[] = ['fake', 'fake_local'];

const embeddingRef = (kind: AiProviderKind, mode: AiMode) => (value: string): AiEmbeddingModelRef | undefined => {
  const slash = value.indexOf('/');
  const provider = catalogProvider(value.slice(0, slash));
  const model = provider?.models.find((entry) => entry.id === value.slice(slash + 1));
  if (slash < 1 || provider === undefined || model === undefined || model.dimension === null) return undefined;
  if (provider.kind !== kind || FAKE_PROVIDERS.includes(provider.id) !== (mode === 'fake')) return undefined;
  return { provider: provider.id, model: model.id, dimension: model.dimension };
};

function providerOf(kind: AiProviderKind, mode: AiMode, value: string) {
  const slash = value.indexOf('/');
  const provider = slash < 1 ? undefined : catalogProvider(value.slice(0, slash));
  if (provider === undefined || provider.kind !== kind || FAKE_PROVIDERS.includes(provider.id) !== (mode === 'fake')) return undefined;
  return { provider, modelId: value.slice(slash + 1) };
}

export const appModelRef = (kind: AiProviderKind, mode: AiMode) => (value: string): AiAppModelRef | undefined => {
  const found = providerOf(kind, mode, value);
  const model = found?.provider.models.find((entry) => entry.id === found.modelId);
  if (found === undefined || model === undefined || model.purpose !== 'chat' || !isOffered(model)) return undefined;
  return { provider: found.provider.id, model: model.id };
};

const appModelEnv = (kind: AiProviderKind, mode: AiMode) => (value: string): AiAppModelRef | null | undefined => {
  const found = providerOf(kind, mode, value);
  if (found === undefined) return undefined;
  const model = found.provider.models.find((entry) => entry.id === found.modelId);
  if (model !== undefined && model.purpose !== 'chat') return undefined;
  return appModelRef(kind, mode)(value) ?? null;
};

const FAKE_APP: AiAppEnv = {
  cloud: { provider: 'fake', model: 'fake-chat' },
  local: { provider: 'fake_local', model: 'fake-local-chat' },
};

const FAKE_EMBEDDING: AiEmbeddingEnv = {
  cloud: { provider: 'fake', model: 'fake-embedding', dimension: 64 },
  local: { provider: 'fake_local', model: 'fake-local-embedding', dimension: 64 },
};

export function readAiEnv(source: Source): AiEnv {
  const checked = checkAiEnv(source);
  if (!checked.ok) throw new AiEnvError(checked.variables);
  return checked.env;
}

export type AiEnvCheck = { readonly ok: true; readonly env: AiEnv } | { readonly ok: false; readonly variables: readonly string[] };

export function checkAiEnv(source: Source): AiEnvCheck {
  const invalid: string[] = [];
  const provider = field<AiMode>(source, 'AI_PROVIDER', invalid, 'auto', (value) => (value === 'fake' || value === 'auto' ? value : undefined));
  const real = provider === 'auto';
  const anthropicApiKey = real ? field(source, 'ANTHROPIC_API_KEY', invalid, undefined, key) : undefined;
  const openaiApiKey = real ? field(source, 'OPENAI_API_KEY', invalid, undefined, key) : undefined;
  const googleApiKey = real ? field(source, 'GOOGLE_GENERATIVE_AI_API_KEY', invalid, undefined, key) : undefined;
  const ollamaBaseUrl = real ? field(source, 'OLLAMA_BASE_URL', invalid, undefined, httpUrl) : undefined;
  const anthropicBaseUrl = real ? field(source, 'ANTHROPIC_BASE_URL', invalid, undefined, httpUrl) : undefined;
  const openaiBaseUrl = real ? field(source, 'OPENAI_BASE_URL', invalid, undefined, httpUrl) : undefined;
  const dailyLimitMicros = field(source, 'AI_DAILY_LIMIT_USD', invalid, 5_000_000, usdToMicros);
  const limitOf = (name: string) => field(source, name, invalid, dailyLimitMicros, usdToMicros);
  const limitMicros: Record<AiProviderId, number> = {
    anthropic: limitOf('AI_LIMIT_ANTHROPIC_USD'),
    openai: limitOf('AI_LIMIT_OPENAI_USD'),
    google: limitOf('AI_LIMIT_GOOGLE_USD'),
    ollama: limitOf('AI_LIMIT_OLLAMA_USD'),
    fake: dailyLimitMicros,
    fake_local: dailyLimitMicros,
  };
  const maxInFlight = field(source, 'AI_MAX_IN_FLIGHT', invalid, 3, integerIn(1, 20));
  const maxSteps = field(source, 'AI_MAX_STEPS', invalid, 8, integerIn(1, 32));
  const callTimeoutSeconds = field(source, 'AI_CALL_TIMEOUT_SECONDS', invalid, 120, integerIn(5, 600));
  const defaults: AiEmbeddingEnv = real ? { cloud: null, local: null } : FAKE_EMBEDDING;
  const embedding: AiEmbeddingEnv = {
    cloud: field<AiEmbeddingModelRef | null>(source, 'AI_EMBEDDING_MODEL', invalid, defaults.cloud, embeddingRef('cloud', provider)),
    local: field<AiEmbeddingModelRef | null>(source, 'AI_EMBEDDING_LOCAL_MODEL', invalid, defaults.local, embeddingRef('local', provider)),
  };
  const appDefaults: AiAppEnv = real ? { cloud: null, local: null } : FAKE_APP;
  const app: AiAppEnv = {
    cloud: field<AiAppModelRef | null>(source, 'AI_APP_MODEL', invalid, appDefaults.cloud, appModelEnv('cloud', provider)),
    local: field<AiAppModelRef | null>(source, 'AI_APP_LOCAL_MODEL', invalid, appDefaults.local, appModelEnv('local', provider)),
  };
  if (invalid.length > 0) return { ok: false, variables: invalid };
  const env: AiEnv = {
    provider,
    anthropicApiKey,
    openaiApiKey,
    googleApiKey,
    ollamaBaseUrl,
    anthropicBaseUrl,
    openaiBaseUrl,
    dailyLimitMicros,
    limitMicros,
    maxInFlight,
    maxSteps,
    callTimeoutSeconds,
    embedding,
    app,
  };
  return { ok: true, env };
}

export const AI_ENV_NAMES: readonly string[] = (() => {
  const names = new Set<string>();
  const recorder: Source = new Proxy<Source>({}, {
    get: (_target, property) => {
      names.add(String(property));
      return undefined;
    },
  });
  checkAiEnv(recorder);
  return [...names];
})();
