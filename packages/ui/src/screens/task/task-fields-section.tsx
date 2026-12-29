import { m } from '@physalis/i18n';
import {
  CalendarIcon,
  CircleChevronDownIcon,
  HashIcon,
  TypeIcon,
  type LucideIcon,
} from 'lucide-react';

import { CustomFieldValue } from '#domain/custom-field-value';
import type { CustomFieldDef, CustomFieldType, TaskDetail, TaskPatch } from '#lib/domain';

import { SectionHeading } from './shared';

export const FIELD_ICON: Record<CustomFieldType, LucideIcon> = {
  text: TypeIcon,
  number: HashIcon,
  date: CalendarIcon,
  dropdown: CircleChevronDownIcon,
};

export interface TaskFieldsSectionProps {
  task: TaskDetail;
  fields: CustomFieldDef[];
  today: string;
  onChange?: ((patch: TaskPatch, baseRevision: number) => void) | undefined;
}

export function TaskFieldsSection({ task, fields, today, onChange }: TaskFieldsSectionProps) {
  return (
    <section aria-labelledby="panel-fields">
      <SectionHeading>
        <span id="panel-fields">{m.tasks.fields}</span>
      </SectionHeading>
      <dl className="flex flex-col border-t border-border">
        {fields.map((field) => {
          const Icon = FIELD_ICON[field.type];
          return (
            <div key={field.id} className="flex min-h-9 items-center gap-2 border-b border-border">
              <dt className="flex w-40 shrink-0 items-center gap-2 text-sm text-muted-foreground">
                <Icon aria-hidden className="size-4 shrink-0" />
                <span className="truncate">{field.name}</span>
              </dt>
              <dd className="flex min-w-0 flex-1 items-center">
                <CustomFieldValue
                  field={field}
                  value={task.fields[field.id] ?? null}
                  today={today}
                  {...(onChange
                    ? {
                        onChange: (value) => {
                          onChange({ fields: { [field.id]: value } }, task.revision);
                        },
                      }
                    : {})}
                />
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}
