import {
  CalendarIcon,
  CircleChevronDownIcon,
  HashIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  TypeIcon,
  type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { m } from '@physalis/i18n';

import { Button } from '#components/button';
import { ConfirmDialog } from '#components/confirm-dialog';
import { Skeleton } from '#components/skeleton';
import { CategoryBadge } from '#domain/category-badge';
import { CustomFieldEditor } from '#domain/custom-field-editor';
import { EmptyState } from '#domain/empty-state';
import {
  CUSTOM_FIELD_TYPE_LABEL,
  type CustomFieldDraft,
  type CustomFieldType,
  type CustomFieldUsage,
  type ListOption,
  type ScreenState,
} from '#lib/domain';
import { formatList } from '#lib/format';
import { Callout } from '#patterns/callout';
import { SettingsLayout } from '#patterns/settings-layout';

export interface CustomFieldsSettingsScreenProps {
  state: ScreenState;
  /** Workspace fields, in order, with the number of tasks that have a value in each. */
  fields: CustomFieldUsage[];
  /** Lists where a field can be turned on. */
  lists: ListOption[];
  onCreateField: (draft: CustomFieldDraft) => void;
  onUpdateField: (fieldId: string, draft: CustomFieldDraft) => void;
  onDeleteField: (fieldId: string) => void;
  /** What prevented saving; it shows above the list and nothing was changed. */
  saveError?: string | null;
  onRetry?: () => void;
}

const TYPE_ICON: Record<CustomFieldType, LucideIcon> = {
  text: TypeIcon,
  number: HashIcon,
  date: CalendarIcon,
  dropdown: CircleChevronDownIcon,
};

function FieldRow({
  usage,
  lists,
  onEdit,
  onDelete,
}: {
  usage: CustomFieldUsage;
  lists: ListOption[];
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { field, taskCount } = usage;
  const Icon = TYPE_ICON[field.type];
  const activeLists = lists.filter((list) => field.listIds.includes(list.id));
  return (
    <li className="flex flex-col gap-2 border-b border-border py-3 sm:flex-row sm:items-center sm:gap-4">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span aria-hidden className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-secondary text-secondary-foreground">
          <Icon className="size-4" />
        </span>
        <div className="flex min-w-0 flex-col gap-1.5">
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span className="truncate text-sm font-semibold text-foreground">{field.name}</span>
            <span className="text-xs text-muted-foreground">{CUSTOM_FIELD_TYPE_LABEL[field.type]}</span>
          </p>
          {field.type === 'dropdown' ? (
            <ul aria-label={m.organize.fieldOptionsOf({ name: field.name })} className="flex flex-wrap gap-1">
              {field.options.map((option) => (
                <li key={option.id}>
                  <CategoryBadge color={option.color}>{option.label}</CategoryBadge>
                </li>
              ))}
            </ul>
          ) : null}
          <p className="text-xs text-pretty text-muted-foreground">
            {activeLists.length === 0
              ? m.organize.notActiveAnywhere
              : m.organize.activeIn({ names: formatList(activeLists.map((list) => list.name)) })}{' '}
            {taskCount === 0 ? m.organize.noTaskHasValue : m.organize.tasksHaveValue({ count: taskCount })}
          </p>
        </div>
      </div>
      <div className="flex gap-1.5 pl-10 sm:pl-0">
        <Button variant="outline" size="sm" onClick={onEdit}>
          <PencilIcon />
          {m.common.edit}
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label={m.organize.deleteFieldNamed({ name: field.name })} className="text-muted-foreground" onClick={onDelete}>
          <Trash2Icon />
        </Button>
      </div>
    </li>
  );
}

export function CustomFieldsSettingsScreen({
  state,
  fields,
  lists,
  onCreateField,
  onUpdateField,
  onDeleteField,
  saveError = null,
  onRetry,
}: CustomFieldsSettingsScreenProps) {
  const [editor, setEditor] = useState<{ fieldId: string | null } | null>(null);
  const [deleting, setDeleting] = useState<CustomFieldUsage | null>(null);
  const editing = editor?.fieldId ? (fields.find((usage) => usage.field.id === editor.fieldId)?.field ?? null) : null;

  const createButton = (
    <Button
      onClick={() => {
        setEditor({ fieldId: null });
      }}
    >
      <PlusIcon />
      {m.organize.newField}
    </Button>
  );

  return (
    <SettingsLayout
      section="fields"
      description={m.organize.fieldsDescription}
      actions={state === 'ready' && fields.length > 0 ? createButton : null}
      busy={state === 'loading'}
    >
      {saveError ? (
        <Callout tone="error" title={m.organize.fieldNotSaved}>
          {saveError}
        </Callout>
      ) : null}

      {state === 'loading' ? (
        <ul className="border-t border-border" aria-busy>
          {Array.from({ length: 3 }, (_, index) => (
            <li key={index} className="flex items-center gap-4 border-b border-border py-3">
              <Skeleton className="size-7" />
              <div className="flex flex-1 flex-col gap-1.5">
                <Skeleton className="h-4 w-40" />
                <Skeleton className="h-3.5 w-64" />
              </div>
              <Skeleton className="hidden h-8 w-24 sm:block" />
            </li>
          ))}
          <span className="sr-only">{m.organize.loadingFields}</span>
        </ul>
      ) : null}

      {state === 'error' ? (
        <EmptyState
          kind="error"
          title={m.organize.fieldsFailed}
          description={m.lists.loadFailedDescription}
          action={
            onRetry ? (
              <Button variant="outline" onClick={onRetry}>
                {m.common.tryAgain}
              </Button>
            ) : null
          }
        />
      ) : null}

      {state === 'ready' && fields.length === 0 ? (
        <EmptyState
          kind="empty"
          title={m.organize.noFieldsYet}
          description={m.organize.noFieldsYetDescription}
          action={createButton}
        />
      ) : null}

      {state === 'ready' && fields.length > 0 ? (
        <ul aria-label={m.organize.customFields} className="border-t border-border">
          {fields.map((usage) => (
            <FieldRow
              key={usage.field.id}
              usage={usage}
              lists={lists}
              onEdit={() => {
                setEditor({ fieldId: usage.field.id });
              }}
              onDelete={() => {
                setDeleting(usage);
              }}
            />
          ))}
        </ul>
      ) : null}

      <CustomFieldEditor
        open={editor !== null}
        onOpenChange={(next) => {
          if (!next) setEditor(null);
        }}
        field={editing}
        lists={lists}
        otherNames={fields.filter((usage) => usage.field.id !== editor?.fieldId).map((usage) => usage.field.name)}
        onSubmit={(draft) => {
          if (editor?.fieldId) onUpdateField(editor.fieldId, draft);
          else onCreateField(draft);
          setEditor(null);
        }}
      />

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(next) => {
          if (!next) setDeleting(null);
        }}
        title={deleting ? m.organize.deleteFieldTitle({ name: deleting.field.name }) : m.organize.deleteFieldTitleUnnamed}
        description={
          deleting
            ? deleting.taskCount === 0
              ? m.organize.deleteUnusedField
              : m.organize.deleteUsedField({ count: deleting.taskCount })
            : ''
        }
        confirmLabel={m.organize.deleteField}
        cancelLabel={m.organize.keepField}
        onConfirm={() => {
          if (deleting) onDeleteField(deleting.field.id);
          setDeleting(null);
        }}
      />
    </SettingsLayout>
  );
}
