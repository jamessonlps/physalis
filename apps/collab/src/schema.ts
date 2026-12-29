import { BaseBasicBlocksPlugin, BaseBasicMarksPlugin } from '@platejs/basic-nodes';
import { BaseCodeBlockPlugin } from '@platejs/code-block';
import { BaseLinkPlugin } from '@platejs/link';
import { BaseListPlugin } from '@platejs/list';
import { BaseMentionPlugin } from '@platejs/mention';
import { BaseTablePlugin } from '@platejs/table';

export const SHARED_TYPE = 'content';

export const SCHEMA_PLUGINS = [
  BaseBasicBlocksPlugin,
  BaseBasicMarksPlugin,
  BaseCodeBlockPlugin,
  BaseLinkPlugin,
  BaseListPlugin,
  BaseMentionPlugin,
  BaseTablePlugin,
];

export const NODE_KEYS = {
  paragraph: 'p',
  headings: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
  blockquote: 'blockquote',
  horizontalRule: 'hr',
  codeBlock: 'code_block',
  codeLine: 'code_line',
  table: 'table',
  tableRow: 'tr',
  tableHeader: 'th',
  tableCell: 'td',
  link: 'a',
  mention: 'mention',
} as const;

export const NODE_ID_OPTIONS = {
  idKey: 'id',
  filterInline: true,
  filterText: true,
  reuseId: true,
} as const;

export const LIST_STYLES = { bulleted: 'disc', numbered: 'decimal', todo: 'todo' } as const;
