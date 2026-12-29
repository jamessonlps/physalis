import { m } from '@physalis/i18n';
import { SlidersHorizontalIcon } from 'lucide-react';

import { Button } from '#components/button';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover';
import type { CustomFieldDef } from '#lib/domain';

import { ReorderableOptions } from './reorderable-options';

interface CardFieldsSettingsProps {
  /** Ids of the fields shown on the card, in order. */
  value: string[];
  /** Custom fields active in the list. */
  fields: CustomFieldDef[];
  onChange: (fieldIds: string[]) => void;
  defaultOpen?: boolean;
}

function CardFieldsSettings({ value, fields, onChange, defaultOpen = false }: CardFieldsSettingsProps) {
  const shown = value.filter((id) => fields.some((field) => field.id === id));
  return (
    <Popover defaultOpen={defaultOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm">
          <SlidersHorizontalIcon />
          {m.lists.cardFields}
          {shown.length > 0 ? <span className="text-primary tabular-nums">{shown.length}</span> : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72">
        {fields.length === 0 ? (
          <p className="text-sm text-muted-foreground">{m.lists.noActiveFields}</p>
        ) : (
          <>
            <ReorderableOptions
              noun={m.lists.fieldNoun}
              options={fields.map((field) => ({ id: field.id, label: field.name }))}
              value={shown}
              onChange={onChange}
              visibleLabel={m.lists.shownOnCard}
              hiddenLabel={m.lists.notOnCard}
            />
            <p className="mt-3 border-t border-border pt-3 text-xs text-muted-foreground">
              {m.lists.cardAlwaysShows}
            </p>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

export { CardFieldsSettings, type CardFieldsSettingsProps };
