import { DEFAULT_COLUMNS, type ListViewOptions } from '@physalis/ui';

export const LIST_VIEW_ID = 'list';
export const BOARD_VIEW_ID = 'board';

export const DEFAULT_VIEW: ListViewOptions = {
  sort: 'manual',
  groupBy: 'status',
  columns: [...DEFAULT_COLUMNS],
  priorities: [],
  types: [],
  showClosed: true,
  tagIds: [],
  cardFieldIds: [],
  query: '',
  filter: null,
};
