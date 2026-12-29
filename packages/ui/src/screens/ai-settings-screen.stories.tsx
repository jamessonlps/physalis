import { BRAIN_ABILITY_GROUPS, type AiBudgetToday, type AiCredentialItem, type AiModelSlotItem, type AiProviderItem, type AiSpacePolicyItem, type BrainAbilityItem } from '#lib/ai-settings';
import { WIDE_STORY } from '#fixtures/viewports';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { AiSettingsScreen } from './ai-settings-screen';

const RESETS_AT = '2026-10-28T00:00:00-03:00';

const budget = (patch: Partial<AiBudgetToday> = {}): AiBudgetToday => ({
  day: '2026-10-27',
  limitMicros: 5_000_000,
  spentMicros: 420_000,
  reservedMicros: 0,
  calls: 12,
  inFlight: 0,
  maxInFlight: 3,
  resetsAt: RESETS_AT,
  ...patch,
});

const CLAUDE: AiProviderItem = {
  id: 'anthropic',
  name: 'Claude',
  kind: 'cloud',
  unavailable: null,
  models: [
    { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', description: 'Fast, for short questions', purpose: 'chat' },
    { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', description: 'Balanced: good for most questions', purpose: 'chat' },
  ],
  budget: budget(),
};

const OPENAI: AiProviderItem = {
  id: 'openai',
  name: 'OpenAI',
  kind: 'cloud',
  unavailable: null,
  models: [
    { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', description: 'Balanced: good for most questions', purpose: 'chat' },
    { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', description: 'Most thorough, for long analyses', purpose: 'chat' },
    { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', description: 'Fast, for short questions', purpose: 'chat' },
    { id: 'gpt-6-luna', name: 'GPT-6 Luna', description: 'Cheapest, for simple tasks', purpose: 'chat' },
    { id: 'text-embedding-3-small', name: 'Small embedding', description: 'Search by meaning, at the lowest cost', purpose: 'embedding' },
  ],
  budget: budget({ spentMicros: 1_150_000, calls: 5 }),
};

const GEMINI: AiProviderItem = {
  id: 'google',
  name: 'Gemini',
  kind: 'cloud',
  unavailable: "This provider's key is missing",
  models: [
    { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', description: 'Balanced: good for most questions', purpose: 'chat' },
    { id: 'gemini-4-neon', name: 'Gemini 4 Neon', description: 'Most thorough, for long analyses', purpose: 'chat' },
  ],
  budget: budget({ spentMicros: 0, calls: 0 }),
};

const OLLAMA: AiProviderItem = {
  id: 'ollama',
  name: 'Ollama',
  kind: 'local',
  unavailable: 'The Ollama address is missing',
  models: [
    { id: 'gemma4', name: 'Gemma 4', description: 'Runs on this machine; nothing leaves it', purpose: 'chat' },
    { id: 'nomic-embed-text', name: 'Nomic Embed Text', description: 'Runs on this machine; nothing leaves it', purpose: 'embedding' },
  ],
  budget: budget({ spentMicros: 0, calls: 0, limitMicros: 5_000_000 }),
};

const WORKSPACE_KEY: AiCredentialItem = { kind: 'key', state: 'configured', source: 'workspace', setAt: '2026-11-21T10:15:00-03:00' };
const ENVIRONMENT_KEY: AiCredentialItem = { kind: 'key', state: 'configured', source: 'environment', setAt: null };
const NO_KEY: AiCredentialItem = { kind: 'key', state: 'missing', source: null, setAt: null };
const NO_URL: AiCredentialItem = { kind: 'url', state: 'missing', source: null, setAt: null };

const WITH_CREDENTIALS: AiProviderItem[] = [
  { ...CLAUDE, credential: WORKSPACE_KEY },
  { ...OPENAI, credential: ENVIRONMENT_KEY },
  { ...GEMINI, credential: NO_KEY },
  { ...OLLAMA, credential: NO_URL },
];

const APP_MODELS: { cloud: AiModelSlotItem; local: AiModelSlotItem } = {
  cloud: {
    value: { providerId: 'anthropic', modelId: 'claude-haiku-5-5' },
    source: 'environment',
    options: [
      { providerId: 'anthropic', modelId: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', providerName: 'Claude', available: true },
      { providerId: 'anthropic', modelId: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', providerName: 'Claude', available: true },
      { providerId: 'openai', modelId: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', providerName: 'OpenAI', available: true },
      { providerId: 'openai', modelId: 'gpt-6-luna', label: 'GPT-6 Luna', providerName: 'OpenAI', available: true },
      { providerId: 'google', modelId: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', providerName: 'Gemini', available: false },
    ],
  },
  local: {
    value: null,
    source: null,
    options: [{ providerId: 'ollama', modelId: 'gemma4', label: 'Gemma 4', providerName: 'Ollama', available: false }],
  },
};

const SPACES: AiSpacePolicyItem[] = [
  { spaceId: 'space-1', name: 'Aurora Studio', localOnly: false },
  { spaceId: 'space-2', name: 'Personal', localOnly: true },
  { spaceId: 'space-3', name: 'Breeze Cooperative', localOnly: false },
];

const BRAIN_ALL_ON: BrainAbilityItem[] = BRAIN_ABILITY_GROUPS.map((group) => ({ group, enabled: true }));

const brain = { brainAbilities: BRAIN_ALL_ON, onSetBrainAbility: logAction('onSetBrainAbility') };

const meta = {
  title: 'Screens/Settings/AI',
  component: AiSettingsScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    state: 'ready',
    providers: [CLAUDE, OPENAI, GEMINI, OLLAMA],
    spaces: SPACES,
    onSetLocalOnly: logAction('onSetLocalOnly'),
    onRetry: logAction('onRetry'),
    onHelpOpenChange: logAction('onHelpOpenChange'),
  },
  decorators: [
    (Story) => (
      <AppFrame section="settings">
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof AiSettingsScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default', args: brain };

export const BrainWithOffGroups: Story = {
  name: 'Brain with groups turned off',
  args: { ...brain, brainAbilities: BRAIN_ALL_ON.map((item) => (item.group === 'archive_docs' || item.group === 'structure' ? { ...item, enabled: false } : item)) },
};

export const SavingOneBrainGroup: Story = {
  name: 'Saving a Brain group',
  args: { ...brain, savingBrainGroup: 'structure' },
};

export const SaveBrainGroupFailed: Story = {
  name: 'Error saving a Brain group',
  args: { ...brain, brainErrors: { edit_docs: "Couldn't save what Brain can do. Nothing was changed. Try again." } },
};

export const DailyLimitReached: Story = {
  name: 'Daily limit reached',
  args: {
    providers: [{ ...CLAUDE, budget: budget({ spentMicros: 5_000_000, calls: 87 }) }, { ...OPENAI, budget: budget({ spentMicros: 4_200_000, reservedMicros: 100_000, inFlight: 1, calls: 31 }) }, GEMINI, OLLAMA],
  },
};

export const ProviderUnavailable: Story = {
  name: 'Provider unavailable',
  args: { providers: [CLAUDE, GEMINI, OLLAMA] },
};

export const NoProviderConfigured: Story = {
  name: 'No provider set up',
  args: {
    providers: [
      { ...CLAUDE, unavailable: "This provider's key is missing", budget: budget({ spentMicros: 0, calls: 0 }) },
      { ...OPENAI, unavailable: "This provider's key is missing", budget: budget({ spentMicros: 0, calls: 0 }) },
      GEMINI,
      OLLAMA,
    ],
  },
};

export const Saving: Story = {
  name: 'Saving',
  args: { savingSpaceId: 'space-2' },
};

export const Invalid: Story = {
  name: 'Error',
  args: { spaceErrors: { 'space-1': "Couldn't save the space's privacy. Nothing was changed. Try again." } },
};

export const Loading: Story = { args: { state: 'loading', providers: null, spaces: null } };

export const NotLoaded: Story = { name: "Didn't load", args: { state: 'error', providers: null, spaces: null } };

export const Mobile: Story = {
  globals: MOBILE_GLOBALS,
  args: { savingSpaceId: null },
};

const editing = {
  onSaveCredential: logAction('onSaveCredential'),
  onRemoveCredential: logAction('onRemoveCredential'),
  onSaveAppModels: logAction('onSaveAppModels'),
};

export const WithKeyStored: Story = {
  name: 'With key added',
  args: { providers: WITH_CREDENTIALS, appModels: APP_MODELS, ...editing },
};

export const UnreadableKey: Story = {
  name: 'Unreadable key',
  args: {
    providers: [
      {
        ...CLAUDE,
        unavailable: "The saved key for this provider can't be read",
        credential: { kind: 'key', state: 'unreadable', source: 'workspace', setAt: '2026-11-21T10:15:00-03:00' },
      },
      ...WITH_CREDENTIALS.slice(1),
    ],
    appModels: APP_MODELS,
    providerErrors: { openai: "Couldn't save the key. Nothing was changed. Try again." },
    ...editing,
  },
};

export const NoSecretsKey: Story = {
  name: 'No key for secrets',
  args: { providers: WITH_CREDENTIALS, secretsKeyMissing: true, appModels: APP_MODELS, ...editing },
};

export const TestMode: Story = {
  name: 'Test mode',
  args: { providers: WITH_CREDENTIALS, mode: 'fake', ...editing },
};

export const CatalogDefaultModel: Story = {
  name: 'Catalog default model',
  args: {
    providers: WITH_CREDENTIALS,
    appModels: { ...APP_MODELS, cloud: { ...APP_MODELS.cloud, source: 'default' } },
    ...editing,
  },
};

export const ChoosingModel: Story = {
  name: 'Choosing the model',
  args: {
    providers: WITH_CREDENTIALS,
    appModels: {
      ...APP_MODELS,
      cloud: { ...APP_MODELS.cloud, value: { providerId: 'anthropic', modelId: 'claude-sonnet-5-5' }, source: 'workspace' },
    },
    modelsError: "Couldn't save the models. Nothing was changed. Try again.",
    ...editing,
  },
};

export const WithHelpOpen: Story = {
  name: 'With help open',
  args: { providers: WITH_CREDENTIALS, appModels: APP_MODELS, helpOpen: true, ...editing },
};

export const HelpOnMobile: Story = {
  name: 'With help open on mobile',
  globals: MOBILE_GLOBALS,
  args: { providers: WITH_CREDENTIALS, appModels: APP_MODELS, helpOpen: true, ...editing },
};

export const WideScreen: Story = { name: 'Wide screen', args: { providers: WITH_CREDENTIALS, appModels: APP_MODELS }, ...WIDE_STORY };
