import type { Messages, PartialMessages } from './messages.ts';
import { createTools, type MessageTools } from './tools.ts';

interface CatalogModule<Catalog> {
  default: (tools: MessageTools) => Catalog;
}

export type LocaleDefinition = { name: string; intl: string } & (
  | { complete: true; load: () => Promise<CatalogModule<Messages>> }
  | { complete: false; load: () => Promise<CatalogModule<PartialMessages>> }
);

function isKeyOf<T extends object>(value: T, key: string): key is Extract<keyof T, string> {
  return Object.hasOwn(value, key);
}

function mergeAreas(base: Messages, partial: PartialMessages): Messages {
  const merged = { ...base };
  for (const area of Object.keys(partial)) {
    if (isKeyOf(merged, area)) Object.assign(merged, { [area]: { ...merged[area], ...partial[area] } });
  }
  return merged;
}

export async function loadCatalog(definition: LocaleDefinition, english: LocaleDefinition): Promise<Messages> {
  const tools = createTools(definition.intl);
  if (definition.complete) return (await definition.load()).default(tools);
  const [base, partial] = await Promise.all([loadCatalog(english, english), definition.load()]);
  return mergeAreas(base, partial.default(tools));
}
