import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { ChevronDownIcon, CopyIcon, EyeIcon, KanbanIcon, ListIcon, PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { useId, useState } from 'react';

import { Button } from '#components/button';
import { ConfirmDialog } from '#components/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '#components/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '#components/dropdown-menu';
import { Input } from '#components/input';
import { Label } from '#components/label';
import { AppLink } from '#components/link';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover';
import { RadioGroup, RadioGroupItem } from '#components/radio-group';
import {
  VIEW_KIND_LABEL,
  type CustomFieldDef,
  type SavedView,
  type Tag,
  type ViewControls,
  type ViewKind,
} from '#lib/domain';
import { changedSettings, describeView } from '#lib/organize';
import { focusRing } from '#lib/styles';

function NameField({ label, help, value, placeholder, onChange }: { label: string; help: string; value: string; placeholder: string; onChange: (value: string) => void }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        autoFocus
        aria-describedby={`${id}-help`}
        placeholder={placeholder}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        {help}
      </p>
    </div>
  );
}

const KIND_ICON = { list: ListIcon, board: KanbanIcon } as const;

const VIEW_KINDS: readonly ViewKind[] = ['list', 'board'];

interface ViewTabsProps extends Pick<ViewControls, 'views' | 'activeId'> {
  listId: string;
  dirty?: boolean;
  /** Fields and tags, for the "What the view stores" dialog to write the names. */
  fields?: CustomFieldDef[];
  tags?: Tag[];
  onCreate?: ViewControls['onCreate'];
  onRename?: ViewControls['onRename'];
  onDuplicate?: ViewControls['onDuplicate'];
  onDelete?: ViewControls['onDelete'];
  /** Opens the active view's menu on mount (for stories). */
  defaultMenuOpen?: boolean;
}

function ViewDetailsDialog({
  view,
  fields,
  tags,
  open,
  onOpenChange,
}: {
  view: SavedView;
  fields: CustomFieldDef[];
  tags: Tag[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const rows = describeView(view.options, { kind: view.kind, fields, tags });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{m.lists.viewKeeps({ name: view.name })}</DialogTitle>
          <DialogDescription>{m.lists.viewKeepsDescription}</DialogDescription>
        </DialogHeader>
        <dl className="flex flex-col gap-1.5 text-sm">
          <div className="flex gap-x-4">
            <dt className="w-28 shrink-0 text-muted-foreground">{m.lists.viewKind}</dt>
            <dd className="min-w-0 font-semibold">{VIEW_KIND_LABEL[view.kind]}</dd>
          </div>
          {rows.map((row) => (
            <div key={row.label} className="flex gap-x-4">
              <dt className="w-28 shrink-0 text-muted-foreground">{row.label}</dt>
              <dd className={cn('min-w-0', row.set ? 'font-semibold text-foreground' : 'text-muted-foreground')}>{row.value}</dd>
            </div>
          ))}
        </dl>
        <pre
          tabIndex={0}
          aria-label={m.lists.viewJson}
          className={cn(
            'max-h-48 overflow-auto rounded-md bg-code-background p-3 font-mono text-xs text-code-foreground',
            focusRing,
          )}
        >
          {JSON.stringify({ kind: view.kind, ...view.options }, null, 2)}
        </pre>
      </DialogContent>
    </Dialog>
  );
}

function RenameField({ name, onDone }: { name: string; onDone: (name: string | null) => void }) {
  const [draft, setDraft] = useState(name);
  return (
    <form
      className="flex items-center"
      onSubmit={(event) => {
        event.preventDefault();
        const value = draft.trim();
        onDone(value === '' || value === name ? null : value);
      }}
    >
      <Input
        autoFocus
        aria-label={m.lists.viewName}
        className="h-7 w-36"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        onBlur={() => {
          const value = draft.trim();
          onDone(value === '' || value === name ? null : value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            onDone(null);
          }
        }}
      />
    </form>
  );
}

function NewViewPopover({ onCreate }: { onCreate: ViewControls['onCreate'] }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<ViewKind>('list');
  const kindId = useId();
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="xs" className="self-center text-muted-foreground">
          <PlusIcon />
          {m.lists.newView}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72">
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            const value = name.trim();
            if (value === '') return;
            onCreate(kind, value);
            setName('');
            setOpen(false);
          }}
        >
          <NameField label={m.lists.viewName} help={m.lists.newViewHelp} placeholder={m.lists.newViewPlaceholder} value={name} onChange={setName} />
          <fieldset className="flex flex-col gap-2" aria-labelledby={kindId}>
            <legend id={kindId} className="text-xs font-semibold text-muted-foreground">
              {m.lists.showAs}
            </legend>
            <RadioGroup
              value={kind}
              onValueChange={(value) => {
                const next = VIEW_KINDS.find((item) => item === value);
                if (next) setKind(next);
              }}
              className="flex gap-4"
            >
              {VIEW_KINDS.map((item) => (
                <label key={item} className="flex cursor-pointer items-center gap-2 text-sm">
                  <RadioGroupItem value={item} />
                  {VIEW_KIND_LABEL[item]}
                </label>
              ))}
            </RadioGroup>
          </fieldset>
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={name.trim() === ''}>
              {m.lists.createView}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

function ViewTabs({
  views,
  activeId,
  listId,
  dirty = false,
  fields = [],
  tags = [],
  onCreate,
  onRename,
  onDuplicate,
  onDelete,
  defaultMenuOpen = false,
}: ViewTabsProps) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<SavedView | null>(null);
  const [inspecting, setInspecting] = useState<SavedView | null>(null);
  const editable = onRename !== undefined || onDuplicate !== undefined || onDelete !== undefined;

  return (
    <>
      <nav
        data-slot="view-tabs"
        aria-label={m.lists.views}
        className="flex min-h-9 items-stretch gap-x-5 flex-wrap border-b border-border"
      >
        {views.map((view) => {
          const Icon = KIND_ICON[view.kind];
          const current = view.id === activeId;
          const to = { kind: view.kind, listId, viewId: view.id };
          return (
            <div key={view.id} data-current={current || undefined} className="group/tab relative flex shrink-0 items-center gap-0.5">
              {renamingId === view.id ? (
                <RenameField
                  name={view.name}
                  onDone={(name) => {
                    setRenamingId(null);
                    if (name !== null) onRename?.(view.id, name);
                  }}
                />
              ) : (
                <AppLink
                  to={to}
                  aria-current={current ? 'page' : undefined}
                  className={cn(
                    'relative inline-flex h-full items-center gap-1.5 rounded-sm px-0.5 text-sm font-semibold whitespace-nowrap text-muted-foreground',
                    'transition-colors duration-fast hover:text-foreground [&_svg]:size-4 [&_svg]:shrink-0',
                    'after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:rounded-full',
                    'aria-[current=page]:text-foreground aria-[current=page]:after:bg-primary',
                    focusRing,
                  )}
                >
                  <Icon aria-hidden />
                  {view.name}
                  {current && dirty ? (
                    <span
                      role="img"
                      aria-label={m.lists.unsavedChanges}
                      className="size-1.5 rounded-full bg-warning"
                      title={m.lists.unsavedChanges}
                    />
                  ) : null}
                </AppLink>
              )}
              {editable && renamingId !== view.id ? (
                <DropdownMenu defaultOpen={defaultMenuOpen && current}>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={m.lists.viewActions({ name: view.name })}
                      className={cn(
                        'text-muted-foreground transition-opacity duration-fast',
                        !current && 'opacity-0 group-focus-within/tab:opacity-100 group-hover/tab:opacity-100',
                      )}
                    >
                      <ChevronDownIcon />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="min-w-52">
                    {!view.builtIn && onRename ? (
                      <DropdownMenuItem
                        onSelect={() => {
                          setRenamingId(view.id);
                        }}
                      >
                        <PencilIcon />
                        {m.lists.rename}
                      </DropdownMenuItem>
                    ) : null}
                    {onDuplicate ? (
                      <DropdownMenuItem
                        onSelect={() => {
                          onDuplicate(view.id);
                        }}
                      >
                        <CopyIcon />
                        {m.lists.duplicate}
                      </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuItem
                      onSelect={() => {
                        setInspecting(view);
                      }}
                    >
                      <EyeIcon />
                      {m.lists.seeWhatViewStores}
                    </DropdownMenuItem>
                    {!view.builtIn && onDelete ? (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          variant="destructive"
                          onSelect={() => {
                            setDeleting(view);
                          }}
                        >
                          <Trash2Icon />
                          {m.lists.deleteView}
                        </DropdownMenuItem>
                      </>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </div>
          );
        })}
        {onCreate ? <NewViewPopover onCreate={onCreate} /> : null}
      </nav>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={m.lists.deleteViewTitle({ name: deleting?.name ?? '' })}
        description={m.lists.deleteViewDescription}
        confirmLabel={m.lists.deleteView}
        cancelLabel={m.lists.keepView}
        onConfirm={() => {
          if (deleting) onDelete?.(deleting.id);
          setDeleting(null);
        }}
      />
      {inspecting ? (
        <ViewDetailsDialog
          view={inspecting}
          fields={fields}
          tags={tags}
          open
          onOpenChange={(open) => {
            if (!open) setInspecting(null);
          }}
        />
      ) : null}
    </>
  );
}

interface UnsavedViewBarProps {
  viewName: string;
  changes: string[];
  onSave: () => void;
  onDiscard: () => void;
  onSaveAsNew: (name: string) => void;
  defaultNaming?: boolean;
}

function UnsavedViewBar({ viewName, changes, onSave, onDiscard, onSaveAsNew, defaultNaming = false }: UnsavedViewBarProps) {
  const [naming, setNaming] = useState(defaultNaming);
  const [name, setName] = useState('');
  return (
    <div
      data-slot="unsaved-view-bar"
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm"
    >
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning" />
      <p className="min-w-0 flex-1 basis-56 text-pretty">
        <span className="font-semibold">{m.lists.unsavedIn({ view: viewName })}</span>
        {changes.length > 0 ? <span className="text-muted-foreground">: {changes.join(', ').toLowerCase()}</span> : null}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="xs" onClick={onSave}>
          {m.common.save}
        </Button>
        <Button size="xs" variant="outline" onClick={onDiscard}>
          {m.lists.discard}
        </Button>
        <Popover open={naming} onOpenChange={setNaming}>
          <PopoverTrigger asChild>
            <Button size="xs" variant="outline">
              {m.lists.saveAsNewView}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-72">
            <form
              className="flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                const value = name.trim();
                if (value === '') return;
                onSaveAsNew(value);
                setName('');
                setNaming(false);
              }}
            >
              <NameField label={m.lists.newViewName} help={m.lists.viewStaysAsItWas({ view: viewName })} placeholder={m.lists.newViewNamePlaceholder} value={name} onChange={setName} />
              <div className="flex justify-end">
                <Button type="submit" size="sm" disabled={name.trim() === ''}>
                  {m.lists.createView}
                </Button>
              </div>
            </form>
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
}

function viewChanges(saved: SavedView | undefined, current: SavedView['options']): string[] {
  return saved ? changedSettings(saved.options, current) : [];
}

export { UnsavedViewBar, ViewDetailsDialog, ViewTabs, viewChanges, type UnsavedViewBarProps, type ViewTabsProps };
