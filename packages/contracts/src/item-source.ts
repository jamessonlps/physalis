import './zod-runtime.ts';
import { z } from 'zod';
import { TAG_IDS_MAX, TagName } from './tags.ts';

export const ITEM_SOURCE_SYSTEMS = ['obsidian'] as const;
export const ItemSourceSystem = z.enum(ITEM_SOURCE_SYSTEMS);
export type ItemSourceSystem = z.infer<typeof ItemSourceSystem>;

export const SOURCE_ACCOUNT_MAX = 200;
export const SOURCE_EXTERNAL_ID_MAX = 1024;

export const ItemSourceInput = z.object({
  system: ItemSourceSystem,
  account: z.string().trim().min(1).max(SOURCE_ACCOUNT_MAX),
  externalId: z.string().min(1).max(SOURCE_EXTERNAL_ID_MAX),
});
export type ItemSourceInput = z.input<typeof ItemSourceInput>;
export type ParsedItemSourceInput = z.output<typeof ItemSourceInput>;

export const ItemTagNames = z.array(TagName).max(TAG_IDS_MAX);
export type ItemTagNames = z.input<typeof ItemTagNames>;
