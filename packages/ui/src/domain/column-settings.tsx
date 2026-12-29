import { m } from '@physalis/i18n';
import { ColumnsIcon } from 'lucide-react';
import { useMemo } from 'react';

import { Button } from '#components/button';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover';
import { DEFAULT_COLUMNS, NATIVE_COLUMNS, type CustomFieldDef, type ListColumnId } from '#lib/domain';
import { columnLabel, fieldColumn, resolveColumns } from '#lib/organize';

import { ReorderableOptions } from './reorderable-options';

interface ColumnSettingsProps {
  /** Visible columns, in order. */
  columns: ListColumnId[];
  /** Custom fields active in the list: each one can become a column. */
  fields: CustomFieldDef[];
  onChange: (columns: ListColumnId[]) => void;
  /** Open on mount (for stories). */
  defaultOpen?: boolean;
}

function ColumnSettings({ columns, fields, onChange, defaultOpen = false }: ColumnSettingsProps) {
  const visible = resolveColumns(columns, fields);
  const options = useMemo(
    () =>
      [...NATIVE_COLUMNS, ...fields.map((field) => fieldColumn(field.id))].map((column) => ({
        id: column,
        label: columnLabel(column, fields),
      })),
    [fields],
  );

  return (
    <Popover defaultOpen={defaultOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm">
          <ColumnsIcon />
          {m.lists.columns}
          <span className="text-primary tabular-nums">{visible.length}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72">
        <ReorderableOptions
          noun={m.lists.columnNoun}
          options={options}
          value={visible}
          onChange={(value) => {
            onChange(resolveColumns(value.map(toColumn), fields));
          }}
          visibleLabel={m.lists.visibleColumns}
          hiddenLabel={m.lists.hiddenColumns}
        />
        <div className="mt-3 flex items-center justify-between gap-2 border-t border-border pt-3">
          <p className="text-xs text-muted-foreground">{m.lists.titleAndStatusStay}</p>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => {
              onChange(resolveColumns([...DEFAULT_COLUMNS, ...fields.map((field) => fieldColumn(field.id))], fields));
            }}
          >
            {m.lists.restore}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function toColumn(id: string): ListColumnId {
  return id.startsWith('field:') ? `field:${id.slice(6)}` : nativeOf(id);
}

function nativeOf(id: string): ListColumnId {
  return NATIVE_COLUMNS.find((column) => column === id) ?? 'priority';
}

export { ColumnSettings, type ColumnSettingsProps };
