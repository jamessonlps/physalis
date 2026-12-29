import './zod-runtime.ts';
import { z } from 'zod';
import { FilterGroup } from './filters.ts';
import { FieldId, TagId, ViewId } from './ids.ts';
import type { Locale } from './locale.ts';
import { LIST_SORTS, PRIORITY_FILTER_VALUES } from './reads.ts';
import { SEARCH_QUERY_MAX_LENGTH } from './search.ts';
import { TAG_IDS_MAX } from './tags.ts';
import { TASK_TYPES } from './tasks.ts';

export const VIEW_OPERATIONS = ['create_view', 'update_view', 'delete_view', 'save_origin_view'] as const;
export const ViewOperation = z.enum(VIEW_OPERATIONS);
export type ViewOperation = z.infer<typeof ViewOperation>;

export const VIEW_KINDS = ['list', 'board'] as const;
export const ViewKind = z.enum(VIEW_KINDS);
export type ViewKind = z.infer<typeof ViewKind>;

export const VIEW_NAME_MAX = 100;
export const VIEW_COLUMNS_MAX = 60;
export const VIEW_CARD_FIELDS_MAX = 50;
export const VIEWS_PER_LIST_MAX = 50;

export const ORIGIN_VIEW_NAMES: Record<ViewKind, string> = { list: 'List', board: 'Board' };

export const ORIGIN_VIEW_NAMES_BY_LOCALE: Readonly<Record<Locale, Record<ViewKind, string>>> = {
  en: ORIGIN_VIEW_NAMES,
  'pt-BR': { list: 'Lista', board: 'Quadro' },
};

export const ViewName = z.string().trim().min(1).max(VIEW_NAME_MAX);

export const FIELD_REF_PREFIX = 'field:';
const FieldRef = z.templateLiteral([FIELD_REF_PREFIX, z.uuid()]);

export const VIEW_NATIVE_GROUP_BY = ['status', 'priority', 'type', 'assignee', 'tag'] as const;
export const VIEW_NATIVE_COLUMNS = ['priority', 'due', 'estimate', 'type', 'tags', 'assignee', 'updated-by'] as const;

export const ViewGroupBy = z.union([z.enum(VIEW_NATIVE_GROUP_BY), FieldRef]);
export type ViewGroupBy = z.infer<typeof ViewGroupBy>;
export const ViewColumn = z.union([z.enum(VIEW_NATIVE_COLUMNS), FieldRef]);
export type ViewColumn = z.infer<typeof ViewColumn>;

export const ViewOptions = z.strictObject({
  version: z.literal(1),
  sort: z.enum(LIST_SORTS),
  groupBy: ViewGroupBy,
  columns: z.array(ViewColumn).max(VIEW_COLUMNS_MAX),
  priorities: z.array(z.enum(PRIORITY_FILTER_VALUES)).max(PRIORITY_FILTER_VALUES.length),
  types: z.array(z.enum(TASK_TYPES)).max(TASK_TYPES.length),
  showClosed: z.boolean(),
  tagIds: z.array(TagId).max(TAG_IDS_MAX),
  cardFieldIds: z.array(FieldId).max(VIEW_CARD_FIELDS_MAX),
  query: z.string().trim().max(SEARCH_QUERY_MAX_LENGTH),
  filter: z.union([FilterGroup, z.null()]),
});
export type ViewOptions = z.infer<typeof ViewOptions>;

export const View = z.object({
  id: ViewId,
  kind: ViewKind,
  name: z.string(),
  builtIn: z.boolean(),
  options: ViewOptions,
  revision: z.int().min(1),
});
export type View = z.infer<typeof View>;

export const ListViewsOutput = z.object({ items: z.array(View) });
export type ListViewsOutput = z.infer<typeof ListViewsOutput>;

export const CreateViewInput = z.object({ kind: ViewKind, name: ViewName, options: ViewOptions });
export type CreateViewInput = z.input<typeof CreateViewInput>;
export type ParsedCreateViewInput = z.output<typeof CreateViewInput>;
export const CreateViewResponse = View;
export type CreateViewResponse = View;

export const UpdateViewInput = z.object({
  expectedRevision: z.int().min(1),
  name: ViewName.optional(),
  options: ViewOptions.optional(),
});
export type UpdateViewInput = z.input<typeof UpdateViewInput>;
export type ParsedUpdateViewInput = z.output<typeof UpdateViewInput>;
export const UpdateViewResponse = View;
export type UpdateViewResponse = View;

export const DeleteViewResponse = z.object({ id: ViewId });
export type DeleteViewResponse = z.infer<typeof DeleteViewResponse>;

export const SaveOriginViewInput = z.object({
  kind: ViewKind,
  expectedRevision: z.int().min(1).nullable(),
  options: ViewOptions,
});
export type SaveOriginViewInput = z.input<typeof SaveOriginViewInput>;
export type ParsedSaveOriginViewInput = z.output<typeof SaveOriginViewInput>;
export const SaveOriginViewResponse = View;
export type SaveOriginViewResponse = View;
