import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { CheckIcon, ChevronDownIcon, PlusIcon, XIcon } from 'lucide-react';
import { Fragment, useId, useState, type ReactNode } from 'react';

import { Button } from '#components/button';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '#components/command';
import { DatePicker } from '#components/date-picker';
import { Input } from '#components/input';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '#components/select';
import {
  PRIORITIES,
  STATUS_GROUPS,
  TASK_TYPES,
  type Actor,
  type CustomFieldDef,
  type FilterCombinator,
  type FilterCondition,
  type FilterGroup,
  type FilterNode,
  type FilterOperator,
  type Status,
  type Tag,
} from '#lib/domain';
import {
  MAX_FILTER_DEPTH,
  addChild,
  countConditions,
  defaultValue,
  describeCondition,
  filterFieldIds,
  filterFieldKind,
  filterFieldLabel,
  filterOperators,
  filterOptions,
  newCondition,
  newGroup,
  operatorLabel,
  operatorNeedsValue,
  removeNode,
  updateNode,
  type FilterContext,
  type FilterOption,
} from '#lib/filter';
import { formatEstimate, formatNumber, parseEstimate, parseNumber } from '#lib/format';
import { fieldFocus } from '#lib/styles';

import { ActorAvatar } from './actor-avatar';
import { CategoryDot } from './category-badge';
import { PriorityGlyph } from './priority-badge';
import { StatusGlyph } from './status-badge';
import { TaskTypeIcon } from './task-fields';

interface FilterBuilderProps {
  value: FilterGroup;
  onChange: (value: FilterGroup) => void;
  /** The list's statuses, the people and agents, the tags and the custom fields: what the conditions offer. */
  statuses?: Status[];
  assignees?: Actor[];
  tags?: Tag[];
  fields?: CustomFieldDef[];
  /** Today (YYYY-MM-DD), for the date picker. */
  today: string;
  /** Shows the readable summary of the filter below the conditions. */
  summary?: boolean;
  className?: string;
}

const COMBINATOR_TEXT: Record<FilterCombinator, string> = {
  and: m.lists.matchAll,
  or: m.lists.matchAny,
};

const selectField = 'min-w-0 flex-1 basis-32 sm:w-40 sm:flex-none';

function OptionMark({ field, option, context }: { field: string; option: FilterOption; context: FilterContext }) {
  switch (field) {
    case 'priority': {
      const priority = PRIORITIES.find((item) => item === option.value);
      return priority ? <PriorityGlyph priority={priority} /> : null;
    }
    case 'status-group': {
      const group = STATUS_GROUPS.find((item) => item === option.value);
      return group ? <StatusGlyph group={group} /> : null;
    }
    case 'status': {
      const status = context.statuses.find((item) => item.id === option.value);
      return status ? <StatusGlyph group={status.group} color={status.color} /> : null;
    }
    case 'type': {
      const type = TASK_TYPES.find((item) => item === option.value);
      return type ? <TaskTypeIcon type={type} /> : null;
    }
    case 'assignee': {
      const actor = context.assignees.find((item) => item.id === option.value);
      return actor ? <ActorAvatar actor={actor} size="xs" withTooltip={false} /> : null;
    }
    case 'tag': {
      const tag = context.tags.find((item) => item.id === option.value);
      return tag ? <CategoryDot color={tag.color} /> : null;
    }
    default: {
      const custom = context.fields.find((item) => `field:${item.id}` === field);
      const choice = custom?.options.find((item) => item.id === option.value);
      return choice ? <CategoryDot color={choice.color} /> : null;
    }
  }
}

function MultiValue({
  field,
  value,
  context,
  label,
  onChange,
}: {
  field: FilterCondition['field'];
  value: string[];
  context: FilterContext;
  label: string;
  onChange: (value: string[]) => void;
}) {
  const options = filterOptions(field, context);
  const chosen = options.filter((option) => value.includes(option.value));
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={m.lists.valuesOf({ field: label })}
          className={cn(
            'flex h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md border border-input bg-card px-2 text-left text-sm shadow-xs transition-colors duration-fast hover:bg-accent/50',
            fieldFocus,
          )}
        >
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-0.5">
            {chosen.length === 0 ? (
              <span className="text-muted-foreground">{m.lists.chooseValues}</span>
            ) : (
              chosen.map((option) => (
                <span key={option.value} className="inline-flex min-w-0 items-center gap-1.5">
                  <OptionMark field={field} option={option} context={context} />
                  <span className="truncate font-semibold">{option.label}</span>
                </span>
              ))
            )}
          </span>
          <ChevronDownIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-0">
        <Command label={m.lists.valuesOf({ field: label })}>
          <CommandInput placeholder={m.lists.searchValues} />
          <CommandList>
            <CommandEmpty>{m.lists.noValueFound}</CommandEmpty>
            {options.map((option) => {
              const selected = value.includes(option.value);
              return (
                <CommandItem
                  key={option.value}
                  value={option.label}
                  onSelect={() => {
                    onChange(selected ? value.filter((id) => id !== option.value) : [...value, option.value]);
                  }}
                >
                  <OptionMark field={field} option={option} context={context} />
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  <CheckIcon aria-hidden className={cn('text-primary', selected ? 'opacity-100' : 'opacity-0')} />
                </CommandItem>
              );
            })}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function CommittedInput({
  label,
  shown,
  placeholder,
  onCommit,
}: {
  label: string;
  shown: string;
  placeholder?: string;
  onCommit: (text: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Input
      aria-label={label}
      placeholder={placeholder}
      className="h-7 w-full"
      value={draft ?? shown}
      onChange={(event) => {
        setDraft(event.target.value);
      }}
      onBlur={() => {
        if (draft !== null) onCommit(draft);
        setDraft(null);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          if (draft !== null) onCommit(draft);
          setDraft(null);
        }
      }}
    />
  );
}

function ValueEditor({
  condition,
  context,
  today,
  onChange,
}: {
  condition: FilterCondition;
  context: FilterContext;
  today: string;
  onChange: (value: FilterCondition['value']) => void;
}) {
  const { field, operator, value } = condition;
  const label = filterFieldLabel(field, context.fields);
  if (!operatorNeedsValue(operator)) return null;
  switch (filterFieldKind(field, context.fields)) {
    case 'select':
    case 'tags':
      return (
        <MultiValue
          field={field}
          value={Array.isArray(value) ? value : []}
          context={context}
          label={label}
          onChange={onChange}
        />
      );
    case 'date':
      return (
        <DatePicker
          label={label}
          value={typeof value === 'string' ? value : null}
          today={today}
          onChange={onChange}
          className="h-7 w-full"
          required
        />
      );
    case 'estimate':
      return (
        <CommittedInput
          label={m.lists.valueOf({ field: label })}
          placeholder={m.lists.estimatePlaceholder}
          shown={typeof value === 'number' ? formatEstimate(value) : ''}
          onCommit={(text) => {
            onChange(parseEstimate(text));
          }}
        />
      );
    case 'number':
      return (
        <CommittedInput
          label={m.lists.valueOf({ field: label })}
          placeholder={m.lists.numberPlaceholder}
          shown={typeof value === 'number' ? formatNumber(value) : ''}
          onCommit={(text) => {
            onChange(parseNumber(text));
          }}
        />
      );
    case 'boolean':
      return null;
    case 'text':
      return (
        <CommittedInput
          label={m.lists.valueOf({ field: label })}
          placeholder={m.lists.textPlaceholder}
          shown={typeof value === 'string' ? value : ''}
          onCommit={(text) => {
            onChange(text.trim() === '' ? null : text);
          }}
        />
      );
  }
}

function ConditionRow({
  condition,
  context,
  today,
  index,
  onChange,
  onRemove,
}: {
  condition: FilterCondition;
  context: FilterContext;
  today: string;
  index: number;
  onChange: (next: FilterCondition) => void;
  onRemove: () => void;
}) {
  const operators = filterOperators(condition.field, context.fields);
  const fieldIds = filterFieldIds(context.fields);
  const nativeIds = fieldIds.filter((id) => !id.startsWith('field:'));
  const customIds = fieldIds.filter((id) => id.startsWith('field:'));
  const position = String(index + 1);

  function changeField(field: string) {
    const next = fieldIds.find((id) => id === field);
    if (!next) return;
    const operator = filterOperators(next, context.fields)[0] ?? 'in';
    onChange({ ...condition, field: next, operator, value: defaultValue(next, operator, context.fields) });
  }

  function changeOperator(operator: string) {
    const next = operators.find((item) => item === operator);
    if (!next) return;
    const keep = operatorNeedsValue(next) && operatorNeedsValue(condition.operator);
    onChange({
      ...condition,
      operator: next,
      value: keep ? condition.value : defaultValue(condition.field, next, context.fields),
    });
  }

  return (
    <li data-slot="filter-condition" className="flex flex-wrap items-center gap-1.5">
      <Select value={condition.field} onValueChange={changeField}>
        <SelectTrigger size="sm" aria-label={m.lists.conditionFieldLabel({ position })} className={selectField}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectLabel>{m.lists.fields}</SelectLabel>
            {nativeIds.map((id) => (
              <SelectItem key={id} value={id}>
                {filterFieldLabel(id, context.fields)}
              </SelectItem>
            ))}
          </SelectGroup>
          {customIds.length > 0 ? (
            <SelectGroup>
              <SelectLabel>{m.lists.customFields}</SelectLabel>
              {customIds.map((id) => (
                <SelectItem key={id} value={id}>
                  {filterFieldLabel(id, context.fields)}
                </SelectItem>
              ))}
            </SelectGroup>
          ) : null}
        </SelectContent>
      </Select>
      <Select value={condition.operator} onValueChange={changeOperator}>
        <SelectTrigger size="sm" aria-label={m.lists.conditionOperatorLabel({ position })} className={selectField}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {operators.map((operator: FilterOperator) => (
            <SelectItem key={operator} value={operator}>
              {operatorLabel(operator, condition.field)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {operatorNeedsValue(condition.operator) && filterFieldKind(condition.field, context.fields) !== 'boolean' ? (
        <div className="order-last w-full min-w-0 sm:order-none sm:w-auto sm:flex-1">
          <ValueEditor
            condition={condition}
            context={context}
            today={today}
            onChange={(value) => {
              onChange({ ...condition, value });
            }}
          />
        </div>
      ) : null}
      <Button variant="ghost" size="icon-xs" aria-label={m.lists.removeCondition({ position })} className="text-muted-foreground" onClick={onRemove}>
        <XIcon />
      </Button>
    </li>
  );
}

function GroupBox({
  group,
  depth,
  context,
  today,
  root,
  onChange,
  onRemove,
}: {
  group: FilterGroup;
  depth: number;
  context: FilterContext;
  today: string;
  root: FilterGroup;
  onChange: (next: FilterGroup) => void;
  onRemove?: (() => void) | undefined;
}) {
  const combinatorId = useId();
  const canNest = depth < MAX_FILTER_DEPTH;
  const update = (id: string, change: (node: FilterNode) => FilterNode | null) => {
    onChange(updateNode(root, id, change));
  };

  return (
    <div
      data-slot="filter-group"
      data-depth={depth}
      className={cn(
        'flex flex-col gap-2',
        depth > 0 && 'rounded-md border border-border border-l-2 border-l-primary/50 p-2.5',
        depth % 2 === 1 && 'bg-muted/50',
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={combinatorId} className="text-sm text-muted-foreground">
          {m.lists.matchBefore}
        </label>
        <Select
          value={group.combinator}
          onValueChange={(next) => {
            if (next === 'and' || next === 'or') update(group.id, (node) => (node.kind === 'group' ? { ...node, combinator: next } : node));
          }}
        >
          <SelectTrigger id={combinatorId} size="sm" className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="and">{COMBINATOR_TEXT.and}</SelectItem>
            <SelectItem value="or">{COMBINATOR_TEXT.or}</SelectItem>
          </SelectContent>
        </Select>
        <span className="text-sm text-muted-foreground">{m.lists.matchAfter}</span>
        {onRemove ? (
          <Button variant="ghost" size="xs" className="ml-auto text-muted-foreground" onClick={onRemove}>
            <XIcon />
            {m.lists.removeGroup}
          </Button>
        ) : null}
      </div>

      {group.children.length === 0 ? (
        <p className="text-sm text-muted-foreground">{m.lists.noConditions}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {group.children.map((child, index) =>
            child.kind === 'condition' ? (
              <ConditionRow
                key={child.id}
                condition={child}
                context={context}
                today={today}
                index={index}
                onChange={(next) => {
                  update(child.id, () => next);
                }}
                onRemove={() => {
                  onChange(removeNode(root, child.id));
                }}
              />
            ) : (
              <li key={child.id}>
                <GroupBox
                  group={child}
                  depth={depth + 1}
                  context={context}
                  today={today}
                  root={root}
                  onChange={onChange}
                  onRemove={() => {
                    onChange(removeNode(root, child.id));
                  }}
                />
              </li>
            ),
          )}
        </ul>
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="xs"
          onClick={() => {
            onChange(addChild(root, group.id, newCondition('priority', context.fields)));
          }}
        >
          <PlusIcon />
          {m.lists.addCondition}
        </Button>
        {canNest ? (
          <Button
            variant="outline"
            size="xs"
            onClick={() => {
              onChange(
                addChild(
                  root,
                  group.id,
                  newGroup(group.combinator === 'and' ? 'or' : 'and', [newCondition('priority', context.fields)]),
                ),
              );
            }}
          >
            <PlusIcon />
            {m.lists.addGroup}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function summaryNodes(group: FilterGroup, context: FilterContext, depth: number): ReactNode {
  const parts = group.children.flatMap((child): ReactNode[] => {
    if (countConditions(child) === 0) return [];
    if (child.kind === 'condition') return [describeCondition(child, context)];
    return [summaryNodes(child, context, depth + 1)];
  });
  if (parts.length === 0) return null;
  const word = group.combinator === 'and' ? m.lists.summaryAnd : m.lists.summaryOr;
  const joined = parts.map((part, index) => (
    <Fragment key={index}>
      {index > 0 ? (
        <>
          {' '}
          <b className="font-bold">{word}</b>{' '}
        </>
      ) : null}
      {part}
    </Fragment>
  ));
  return depth > 0 && parts.length > 1 ? <>({joined})</> : <>{joined}</>;
}

function FilterSummary({ filter, context, className }: { filter: FilterGroup; context: FilterContext; className?: string }) {
  const text = summaryNodes(filter, context, 0);
  return (
    <p data-slot="filter-summary" className={cn('text-sm text-pretty', className)}>
      {text ?? <span className="text-muted-foreground">{m.lists.noCompleteCondition}</span>}
    </p>
  );
}

function FilterBuilder({
  value,
  onChange,
  statuses = [],
  assignees = [],
  tags = [],
  fields = [],
  today,
  summary = true,
  className,
}: FilterBuilderProps) {
  const context: FilterContext = { statuses, assignees, tags, fields };
  return (
    <div data-slot="filter-builder" className={cn('flex flex-col gap-4', className)}>
      <GroupBox group={value} depth={0} context={context} today={today} root={value} onChange={onChange} />
      {summary ? (
        <div className="flex flex-col gap-1 rounded-md bg-secondary px-3 py-2.5">
          <p className="text-xs font-semibold text-muted-foreground">{m.lists.filterSummary}</p>
          <FilterSummary filter={value} context={context} />
        </div>
      ) : null}
    </div>
  );
}

export { FilterBuilder, FilterSummary, type FilterBuilderProps };
