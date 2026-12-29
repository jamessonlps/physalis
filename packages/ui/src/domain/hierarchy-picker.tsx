import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { CheckIcon, ChevronRightIcon, ChevronsUpDownIcon, FolderIcon, ListIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '#components/command';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover';
import type { FolderNode, HierarchyTarget, PathSegment, SpaceNode } from '#lib/domain';
import { childLevel, LIST_PICKER_DEPTH, PICKER_INDENT, type ContainerLevel, type FolderLevel, type PickerDepth } from '#lib/folder-tree';
import { fieldFocus, fieldInvalid } from '#lib/styles';

type NodeKind = HierarchyTarget['kind'];

const KIND_LABEL: Record<NodeKind, string> = { space: m.common.spaceKind, folder: m.common.folderKind, list: m.common.listKind };

interface FlatNode {
  kind: NodeKind;
  id: string;
  name: string;
  depth: PickerDepth;
  path: PathSegment[];
}

function flatten(spaces: SpaceNode[]): FlatNode[] {
  return spaces.flatMap((space) => {
    const spacePath: PathSegment[] = [{ id: space.id, name: space.name, kind: 'space' }];
    const listNode = (list: { id: string; name: string }, container: ContainerLevel, above: PathSegment[]): FlatNode => ({
      kind: 'list',
      id: list.id,
      name: list.name,
      depth: LIST_PICKER_DEPTH[container],
      path: [...above, { id: list.id, name: list.name, kind: 'list' }],
    });
    const folderNodes = (folders: readonly FolderNode[], level: FolderLevel, above: PathSegment[]): FlatNode[] =>
      folders.flatMap((folder) => {
        const folderPath: PathSegment[] = [...above, { id: folder.id, name: folder.name, kind: 'folder' }];
        const next = childLevel(level);
        return [
          { kind: 'folder' as const, id: folder.id, name: folder.name, depth: level, path: folderPath },
          ...(next === null ? [] : folderNodes(folder.folders ?? [], next, folderPath)),
          ...folder.lists.map((list) => listNode(list, level, folderPath)),
        ];
      });
    return [
      { kind: 'space' as const, id: space.id, name: space.name, depth: 0 as const, path: spacePath },
      ...folderNodes(space.folders, 1, spacePath),
      ...space.lists.map((list) => listNode(list, 0, spacePath)),
    ];
  });
}

function hierarchyPath(spaces: SpaceNode[], target: HierarchyTarget): PathSegment[] {
  return flatten(spaces).find((node) => node.kind === target.kind && node.id === target.id)?.path ?? [];
}

function NodeIcon({ kind, name }: { kind: NodeKind; name: string }) {
  if (kind === 'space') {
    return (
      <span
        aria-hidden
        className="flex size-4 shrink-0 items-center justify-center rounded-xs bg-foreground text-2xs font-bold text-background"
      >
        {name.charAt(0).toUpperCase()}
      </span>
    );
  }
  const Icon = kind === 'folder' ? FolderIcon : ListIcon;
  return <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />;
}

function PathText({ path }: { path: PathSegment[] }) {
  return (
    <span className="flex min-w-0 items-center gap-0.5">
      {path.map((segment, index) => (
        <span key={segment.id} className="flex min-w-0 items-center gap-0.5">
          {index > 0 ? <ChevronRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" /> : null}
          <span className={cn('truncate', index === path.length - 1 ? 'font-semibold text-foreground' : 'text-muted-foreground')}>
            {segment.name}
          </span>
        </span>
      ))}
    </span>
  );
}

interface HierarchyPickerProps {
  spaces: SpaceNode[];
  value: HierarchyTarget | null;
  onChange: (target: HierarchyTarget, path: PathSegment[]) => void;
  /** Levels that can be chosen; the others appear as context. */
  selectable?: readonly NodeKind[];
  /**
   * Places already chosen (the destinations of an agent session): each one and everything inside it appears as "Already included",
   * and cannot be chosen again.
   */
  included?: readonly HierarchyTarget[];
  /**
   * Why a node cannot be chosen (a destination of a move that does not fit, like "Goes past the limit of 4 levels"), or null when
   * it can: the node appears disabled with the reason next to it.
   */
  disabledReason?: (target: HierarchyTarget) => string | null;
  /** Field name, for screen readers. */
  label: string;
  placeholder?: string;
  /** Own trigger (receives asChild); without it, a field with the chosen path. */
  children?: ReactNode;
  disabled?: boolean;
  /** Open on mount (for stories). */
  defaultOpen?: boolean;
  id?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
}

function HierarchyPicker({
  spaces,
  value,
  onChange,
  selectable = ['space', 'folder', 'list'],
  included = [],
  disabledReason,
  label,
  placeholder = m.shell.pickWhere,
  children,
  disabled = false,
  defaultOpen = false,
  ...fieldProps
}: HierarchyPickerProps) {
  const [open, setOpen] = useState(defaultOpen);
  const nodes = flatten(spaces);
  const path = value ? hierarchyPath(spaces, value) : [];

  const trigger = children ?? (
    <button
      type="button"
      role="combobox"
      aria-expanded={open}
      aria-label={path.length > 0 ? `${label}: ${path.map((segment) => segment.name).join(' › ')}` : label}
      disabled={disabled}
      id={fieldProps.id}
      aria-describedby={fieldProps['aria-describedby']}
      aria-invalid={fieldProps['aria-invalid']}
      className={cn(
        'flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md border border-input bg-card px-2.5 text-left text-sm shadow-xs',
        'transition duration-fast ease-standard hover:bg-accent/50 disabled:cursor-not-allowed disabled:opacity-50',
        fieldFocus,
        fieldInvalid,
      )}
    >
      {path.length > 0 && value ? (
        <>
          <NodeIcon kind={value.kind} name={path[0]?.name ?? ''} />
          <span className="min-w-0 flex-1">
            <PathText path={path} />
          </span>
        </>
      ) : (
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{placeholder}</span>
      )}
      <ChevronsUpDownIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild disabled={disabled}>
        {trigger}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-(--radix-popover-trigger-width) min-w-72 p-0">
        <Command label={label}>
          <CommandInput placeholder={m.shell.pickerSearch} />
          <CommandList className="max-h-72">
            <CommandEmpty>{m.shell.pickerEmpty}</CommandEmpty>
            <CommandGroup>
              {nodes.map((node) => {
                const already = node.path.some((segment) => included.some((place) => place.kind === segment.kind && place.id === segment.id));
                const reason = already || !selectable.includes(node.kind) ? null : (disabledReason?.({ kind: node.kind, id: node.id }) ?? null);
                const allowed = selectable.includes(node.kind) && !already && reason === null;
                const checked = value?.kind === node.kind && value.id === node.id;
                return (
                  <CommandItem
                    key={`${node.kind}:${node.id}`}
                    value={`${node.kind}:${node.id}`}
                    keywords={node.path.map((segment) => segment.name)}
                    disabled={!allowed}
                    data-depth={node.depth}
                    className={PICKER_INDENT[node.depth]}
                    onSelect={() => {
                      onChange({ kind: node.kind, id: node.id }, node.path);
                      setOpen(false);
                    }}
                  >
                    <NodeIcon kind={node.kind} name={node.name} />
                    <span className={cn('min-w-0 flex-1 truncate', node.kind === 'space' && 'font-semibold')}>{node.name}</span>
                    <span className="sr-only">{KIND_LABEL[node.kind]}</span>
                    {already ? <span className="shrink-0 text-xs text-muted-foreground">{m.shell.alreadyIncluded}</span> : null}
                    {reason === null ? null : <span className="max-w-40 shrink-0 truncate text-xs text-muted-foreground">{reason}</span>}
                    <CheckIcon aria-hidden className={cn('text-primary', checked ? 'opacity-100' : 'opacity-0')} />
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export { HierarchyPicker, PathText, hierarchyPath, type HierarchyPickerProps };
