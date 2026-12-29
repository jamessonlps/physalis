import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type UniqueIdentifier,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { cn } from 'cn';
import { GripVerticalIcon, PlusIcon, Trash2Icon, TriangleAlertIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { m } from '@physalis/i18n';

import { Button } from '#components/button';
import { Checkbox } from '#components/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '#components/dialog';
import { Input } from '#components/input';
import { Label } from '#components/label';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/select';
import {
  CATEGORY_COLOR_LABEL,
  CATEGORY_COLORS,
  CUSTOM_FIELD_TYPE_LABEL,
  CUSTOM_FIELD_TYPES,
  nativeFieldNameOf,
  type CustomFieldDef,
  type CustomFieldDraft,
  type CustomFieldOption,
  type CustomFieldType,
  type ListOption,
} from '#lib/domain';
import { focusRing } from '#lib/styles';

import type {} from './dnd-kit-jsx';
import { CATEGORY_SOLID_CLASS } from './category-badge';
import { CategoryColorPicker } from './category-color-picker';

interface CustomFieldEditorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Field to edit; null creates a new one. */
  field: CustomFieldDef | null;
  /** Lists in which the field can be activated. */
  lists: ListOption[];
  /** Names of the other fields, to refuse a repeat. */
  otherNames?: string[];
  onSubmit: (draft: CustomFieldDraft) => void;
}

function isFieldType(value: string): value is CustomFieldType {
  return CUSTOM_FIELD_TYPES.some((type) => type === value);
}

let optionCounter = 0;

function newOptionId(): string {
  optionCounter += 1;
  return `new-option-${String(optionCounter)}`;
}

function OptionRow({
  option,
  onChange,
  onRemove,
}: {
  option: CustomFieldOption;
  onChange: (option: CustomFieldOption) => void;
  onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: option.id,
  });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        'flex items-center gap-2 rounded-md border border-border bg-card py-1 pr-1.5 pl-1',
        isDragging && 'z-sticky border-transparent shadow-lg',
      )}
    >
      <button
        ref={setActivatorNodeRef}
        type="button"
        data-slot="drag-handle"
        {...attributes}
        {...listeners}
        aria-roledescription={m.lists.dragHandle}
        aria-label={m.organize.moveOption({ name: option.label })}
        className={cn(
          'flex h-7 w-5 shrink-0 cursor-grab items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground',
          isDragging && 'cursor-grabbing',
          focusRing,
        )}
      >
        <GripVerticalIcon aria-hidden className="size-4" />
      </button>
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={m.organize.optionColorIs({ name: option.label, color: CATEGORY_COLOR_LABEL[option.color] })}
            title={CATEGORY_COLOR_LABEL[option.color]}
            className={cn('size-5 shrink-0 cursor-pointer rounded-full', CATEGORY_SOLID_CLASS[option.color], focusRing)}
          />
        </PopoverTrigger>
        <PopoverContent align="start" className="w-auto">
          <CategoryColorPicker
            value={option.color}
            label={m.organize.optionColor({ name: option.label })}
            onChange={(color) => {
              onChange({ ...option, color });
            }}
          />
        </PopoverContent>
      </Popover>
      <Input
        aria-label={m.organize.optionName({ name: option.label })}
        className="h-7 flex-1 border-transparent bg-transparent shadow-none hover:border-input"
        value={option.label}
        maxLength={40}
        onChange={(event) => {
          onChange({ ...option, label: event.target.value });
        }}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={m.organize.deleteOption({ name: option.label })}
        className="text-muted-foreground"
        onClick={onRemove}
      >
        <Trash2Icon />
      </Button>
    </li>
  );
}

function OptionsEditor({
  options,
  onChange,
  error,
}: {
  options: CustomFieldOption[];
  onChange: (options: CustomFieldOption[]) => void;
  error: string | null;
}) {
  const [draft, setDraft] = useState('');
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space', 'Enter'] },
    }),
  );
  const ids = options.map((option) => option.id);
  const nameOf = (id: UniqueIdentifier) => options.find((option) => option.id === String(id))?.label ?? String(id);
  const positionOf = (id: UniqueIdentifier) => m.lists.optionPosition({ position: String(ids.indexOf(String(id)) + 1), total: String(ids.length) });
  const announcements: Announcements = {
    onDragStart: ({ active }) => m.organize.pickedFieldOption({ name: nameOf(active.id), position: positionOf(active.id) }),
    onDragOver: ({ active, over }) => (over ? m.lists.isAt({ name: nameOf(active.id), position: positionOf(over.id) }) : m.lists.outOfList({ name: nameOf(active.id) })),
    onDragEnd: ({ active, over }) => (over ? m.organize.optionDropped({ name: nameOf(active.id), position: positionOf(over.id) }) : m.lists.backInPlace({ name: nameOf(active.id) })),
    onDragCancel: ({ active }) => m.organize.optionDragCanceled({ name: nameOf(active.id) }),
  };

  function handleDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from >= 0 && to >= 0) onChange(arrayMove(options, from, to));
  }

  function add() {
    const label = draft.trim();
    if (label === '') return;
    const color = CATEGORY_COLORS[options.length % CATEGORY_COLORS.length] ?? 'gray';
    onChange([...options, { id: newOptionId(), label, color }]);
    setDraft('');
  }

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="pb-1 text-sm font-semibold text-foreground">{m.organize.options}</legend>
      <p className="-mt-1 text-xs text-muted-foreground">{m.organize.optionsHint}</p>
      {options.length > 0 ? (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
          accessibility={{
            announcements,
            screenReaderInstructions: {
              draggable: m.lists.rowSortInstructions,
            },
          }}
        >
          <SortableContext items={ids} strategy={verticalListSortingStrategy}>
            <ul className="flex flex-col gap-1.5">
              {options.map((option) => (
                <OptionRow
                  key={option.id}
                  option={option}
                  onChange={(next) => {
                    onChange(options.map((item) => (item.id === option.id ? next : item)));
                  }}
                  onRemove={() => {
                    onChange(options.filter((item) => item.id !== option.id));
                  }}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      ) : null}
      <div className="flex items-center gap-2">
        <PlusIcon aria-hidden className="ml-1.5 size-4 shrink-0 text-muted-foreground" />
        <Input
          aria-label={m.organize.newOption}
          placeholder={m.organize.addOptionPlaceholder}
          className="h-8"
          value={draft}
          maxLength={40}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              add();
            }
          }}
        />
      </div>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </fieldset>
  );
}

function EditorForm({
  field,
  lists,
  otherNames,
  onCancel,
  onSubmit,
}: {
  field: CustomFieldDef | null;
  lists: ListOption[];
  otherNames: string[];
  onCancel: () => void;
  onSubmit: (draft: CustomFieldDraft) => void;
}) {
  const [name, setName] = useState(field?.name ?? '');
  const [type, setType] = useState<CustomFieldType>(field?.type ?? 'dropdown');
  const [options, setOptions] = useState<CustomFieldOption[]>(field?.options ?? []);
  const [listIds, setListIds] = useState<string[]>(field?.listIds ?? []);
  const [touched, setTouched] = useState(false);
  const listsLabelId = useId();
  const nameId = useId();
  const nameErrorId = useId();
  const typeId = useId();
  const typeHelpId = useId();
  const native = nativeFieldNameOf(name);
  const trimmed = name.trim();
  const duplicate = otherNames.some((other) => other.trim().toLowerCase() === trimmed.toLowerCase());
  const nameError = trimmed === '' ? m.organize.fieldNeedsName : duplicate ? m.organize.fieldNameTaken : null;
  const optionsError =
    type !== 'dropdown'
      ? null
      : options.length === 0
        ? m.organize.addAnOption
        : options.some((option) => option.label.trim() === '')
          ? m.organize.nameAllOptions
          : null;
  const blocked = native !== null || nameError !== null || optionsError !== null;

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        setTouched(true);
        if (blocked) return;
        onSubmit({
          name: trimmed,
          type,
          options: type === 'dropdown' ? options.map((option) => ({ ...option, label: option.label.trim() })) : [],
          listIds,
        });
      }}
    >
      <div className="flex flex-col gap-1">
        <Label htmlFor={nameId}>{m.organize.fieldName}</Label>
        <Input
          id={nameId}
          autoFocus
          placeholder={m.organize.fieldNamePlaceholder}
          value={name}
          maxLength={60}
          aria-invalid={(touched && nameError !== null) || undefined}
          aria-describedby={touched && nameError !== null ? nameErrorId : undefined}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
        {touched && nameError !== null ? (
          <p id={nameErrorId} className="text-xs text-destructive">
            {nameError}
          </p>
        ) : null}
      </div>
      {native !== null ? (
        <p role="alert" className="flex gap-3 rounded-lg border border-warning/60 bg-warning/12 p-3 text-sm text-foreground">
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
          <span className="flex flex-col gap-0.5">
            <span className="font-bold">{m.organize.alreadyTaskField({ name: `${native.charAt(0).toUpperCase()}${native.slice(1)}` })}</span>
            <span className="text-pretty">
              {m.organize.oneFieldPerConcept}
            </span>
          </span>
        </p>
      ) : null}
      <div className="flex flex-col gap-1">
        <Label htmlFor={typeId}>{m.organize.fieldType}</Label>
        <Select
          value={type}
          disabled={field !== null}
          onValueChange={(value) => {
            if (isFieldType(value)) setType(value);
          }}
        >
          <SelectTrigger id={typeId} className="w-full" aria-describedby={typeHelpId}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CUSTOM_FIELD_TYPES.map((item) => (
              <SelectItem key={item} value={item}>
                {CUSTOM_FIELD_TYPE_LABEL[item]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p id={typeHelpId} className="text-xs text-muted-foreground">
          {field ? m.organize.typeFixed : m.organize.typeHelp}
        </p>
      </div>
      {type === 'dropdown' ? <OptionsEditor options={options} onChange={setOptions} error={touched ? optionsError : null} /> : null}
      <fieldset aria-labelledby={listsLabelId} className="flex min-w-0 flex-col gap-2">
        <legend id={listsLabelId} className="pb-1 text-sm font-semibold text-foreground">
          {m.organize.activeInLists}
        </legend>
        <p className="-mt-1 text-xs text-muted-foreground">{m.organize.activeInListsHint}</p>
        <ul className="flex max-h-48 flex-col overflow-y-auto rounded-md border border-border">
          {lists.map((list) => (
            <li key={list.id} className="border-b border-border last:border-b-0">
              <label className="flex min-h-9 cursor-pointer items-center gap-2.5 px-2.5 py-1.5 text-sm hover:bg-accent/40">
                <Checkbox
                  checked={listIds.includes(list.id)}
                  onCheckedChange={(checked) => {
                    setListIds(checked === true ? [...listIds, list.id] : listIds.filter((id) => id !== list.id));
                  }}
                />
                <span className="min-w-0 flex-1 truncate">{list.name}</span>
                <span className="truncate text-xs text-muted-foreground">{list.location}</span>
              </label>
            </li>
          ))}
        </ul>
      </fieldset>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onCancel}>
          {m.common.cancel}
        </Button>
        <Button type="submit" disabled={touched && blocked}>
          {field ? m.organize.saveField : m.organize.createField}
        </Button>
      </DialogFooter>
    </form>
  );
}

function CustomFieldEditor({ open, onOpenChange, field, lists, otherNames = [], onSubmit }: CustomFieldEditorProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{field ? m.organize.editFieldTitle({ name: field.name }) : m.organize.newCustomField}</DialogTitle>
          <DialogDescription>
            {field
              ? m.organize.editFieldDescription
              : m.organize.newFieldDescription}
          </DialogDescription>
        </DialogHeader>
        <EditorForm
          key={field?.id ?? 'new'}
          field={field}
          lists={lists}
          otherNames={otherNames}
          onCancel={() => {
            onOpenChange(false);
          }}
          onSubmit={onSubmit}
        />
      </DialogContent>
    </Dialog>
  );
}

export { CustomFieldEditor, type CustomFieldEditorProps };
