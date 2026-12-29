import { m } from '@physalis/i18n';
import {
  CornerDownLeftIcon,
  FileQuestionIcon,
  FileTextIcon,
  KeyboardIcon,
  ListIcon,
  LoaderCircleIcon,
  MoonIcon,
  PlusIcon,
  RotateCwIcon,
  SearchIcon,
  SunIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';

import {
  CommandDialog,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from '#components/command';
import { Kbd, KbdGroup } from '#components/kbd';
import { RichMessage } from '#components/rich-message';
import { useTheme } from '#components/theme-provider';
import type { CommandPaletteDoc, ListOption, Status } from '#lib/domain';
import {
  PALETTE_DEGRADED,
  PALETTE_HIGHLIGHT_START,
  paletteHighlightMove,
  paletteHighlightValue,
  type PaletteHighlight,
} from '#lib/search';

import { RefChip } from './ref-chip';
import { StatusGlyph } from './status-badge';

export interface CommandPaletteTask {
  ref: string;
  title: string;
  status: Status;
  location: string;
}

export type CommandPaletteRecent = ({ kind: 'task' } & CommandPaletteTask) | ({ kind: 'list' } & ListOption);

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tasks: CommandPaletteTask[];
  /** Docs the palette can open; with `onQueryChange`, they are already the results of the text, like `tasks`. */
  docs?: CommandPaletteDoc[];
  lists: ListOption[];
  /** Tasks and lists opened last, from most recent to oldest. */
  recent: CommandPaletteRecent[];
  onOpenTask: (ref: string) => void;
  /** Opens a doc by its ref (DOC-12); without this function, the palette shows no docs. */
  onOpenDoc?: (ref: string) => void;
  onOpenList: (listId: string) => void;
  /** Creates a task in the open list (or in the first list) and opens it in the panel. */
  onCreateTask?: () => void;
  /** Where the new task goes, like "em Backend". */
  createTaskHint?: string;
  /** Opens "Search" with the typed text. */
  onOpenSearch: (query: string) => void;
  onShowShortcuts?: () => void;
  /** Ctrl+K (or Cmd+K) opens and closes the palette from any screen. */
  listenForShortcut?: boolean;
  /** Initial text of the field (for stories). */
  defaultQuery?: string;
  /**
   * Reports the typed text (also when cleared and when closed, with ''), so the app
   * searches tasks and docs. With this function, `tasks` and `docs` are already the
   * results of the text and the palette shows them as they come; without it, it filters both
   * locally.
   */
  onQueryChange?: (query: string) => void;
  /** The search for the current text has not responded yet (only with `onQueryChange`). */
  loading?: boolean;
  /**
   * The search for the current text failed (only with `onQueryChange`). The palette warns in
   * the place of "Nothing found" and keeps the lists and actions filtered here.
   */
  error?: boolean;
  /** Searches the current text again; the error line offers "Try again" when there is one. */
  onRetry?: () => void;
  /**
   * The search by meaning is down: results come from the words only.
   * One line warns after the results; nothing is blocked. Without this (and without a
   * configured model), the palette shows nothing: that is the normal state.
   */
  degraded?: boolean;
}

const REF_PATTERN = /^[a-z]+-\d+$/i;
const DOC_REF_PATTERN = /^doc-\d+$/i;
const MAX_TASKS = 8;

function normalize(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

function matches(terms: string[], ...fields: string[]): boolean {
  const haystack = normalize(fields.join(' '));
  return terms.every((term) => haystack.includes(term));
}

function TaskItem({ task, onSelect }: { task: CommandPaletteTask; onSelect: () => void }) {
  return (
    <CommandItem value={`task:${task.ref}`} onSelect={onSelect}>
      <StatusGlyph group={task.status.group} color={task.status.color} />
      <RefChip code={task.ref} />
      <span className="min-w-0 flex-1 truncate">{task.title}</span>
      <CommandShortcut className="hidden max-w-48 truncate sm:block">{task.location}</CommandShortcut>
    </CommandItem>
  );
}

function DocItem({ doc, onSelect }: { doc: CommandPaletteDoc; onSelect: () => void }) {
  return (
    <CommandItem value={`doc:${doc.ref}`} onSelect={onSelect}>
      <FileTextIcon />
      <span className="sr-only">{m.shell.doc}</span>
      <RefChip code={doc.ref} />
      <span className="min-w-0 flex-1 truncate">{doc.title}</span>
      {doc.location !== '' ? <CommandShortcut className="hidden max-w-48 truncate sm:block">{doc.location}</CommandShortcut> : null}
    </CommandItem>
  );
}

function ListItem({ list, onSelect }: { list: ListOption; onSelect: () => void }) {
  return (
    <CommandItem value={`list:${list.id}`} onSelect={onSelect}>
      <ListIcon />
      <span className="min-w-0 flex-1 truncate">{list.name}</span>
      <CommandShortcut className="hidden max-w-48 truncate sm:block">{list.location}</CommandShortcut>
    </CommandItem>
  );
}

interface Action {
  id: string;
  label: string;
  icon: ReactNode;
  keywords: string;
  hint?: ReactNode;
  run: () => void;
}

function CommandPalette({
  open,
  onOpenChange,
  tasks,
  docs = [],
  lists,
  recent,
  onOpenTask,
  onOpenDoc,
  onOpenList,
  onCreateTask,
  createTaskHint,
  onOpenSearch,
  onShowShortcuts,
  listenForShortcut = true,
  defaultQuery = '',
  onQueryChange,
  loading = false,
  error = false,
  onRetry,
  degraded = false,
}: CommandPaletteProps) {
  const [query, setQueryState] = useState(defaultQuery);
  const [highlight, setHighlight] = useState<PaletteHighlight>(PALETTE_HIGHLIGHT_START);
  function setQuery(next: string) {
    setQueryState(next);
    setHighlight(PALETTE_HIGHLIGHT_START);
    onQueryChange?.(next);
  }
  const { resolvedTheme, setTheme } = useTheme();

  useEffect(() => {
    if (!listenForShortcut) return undefined;
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        onOpenChange(!open);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [listenForShortcut, onOpenChange, open]);

  function run(action: () => void) {
    onOpenChange(false);
    setQuery('');
    action();
  }

  const trimmed = query.trim();
  const terms = normalize(trimmed).split(/\s+/).filter((term) => term !== '');
  const searching = terms.length > 0;

  const actions: Action[] = [
    ...(onCreateTask
      ? [
          {
            id: 'create-task',
            label: m.shell.createTask,
            icon: <PlusIcon />,
            keywords: m.shell.createTaskKeywords,
            ...(createTaskHint ? { hint: createTaskHint } : {}),
            run: onCreateTask,
          },
        ]
      : []),
    {
      id: 'theme',
      label: resolvedTheme === 'dark' ? m.shell.switchToLight : m.shell.switchToDark,
      icon: resolvedTheme === 'dark' ? <SunIcon /> : <MoonIcon />,
      keywords: m.shell.themeKeywords,
      run: () => {
        setTheme(resolvedTheme === 'dark' ? 'light' : 'dark');
      },
    },
    {
      id: 'search',
      label: m.shell.openSearch,
      icon: <SearchIcon />,
      keywords: m.shell.searchKeywords,
      hint: <Kbd>/</Kbd>,
      run: () => {
        onOpenSearch('');
      },
    },
    ...(onShowShortcuts
      ? [
          {
            id: 'shortcuts',
            label: m.shell.seeShortcuts,
            icon: <KeyboardIcon />,
            keywords: m.shell.shortcutsKeywords,
            hint: <Kbd>?</Kbd>,
            run: onShowShortcuts,
          },
        ]
      : []),
  ];

  const waiting = searching && loading && onQueryChange !== undefined;
  const failed = searching && error && !waiting && onQueryChange !== undefined;
  const foundTasks = !searching
    ? []
    : onQueryChange
      ? tasks.slice(0, MAX_TASKS)
      : tasks.filter((task) => matches(terms, task.ref, task.title, task.location)).slice(0, MAX_TASKS);
  const foundDocs = !searching || !onOpenDoc
    ? []
    : onQueryChange
      ? docs.slice(0, MAX_TASKS)
      : docs.filter((doc) => matches(terms, doc.ref, doc.title, doc.location)).slice(0, MAX_TASKS);
  const foundLists = searching ? lists.filter((list) => matches(terms, list.name, list.location)) : [];
  const foundActions = searching ? actions.filter((action) => matches(terms, action.label, action.keywords)) : actions;
  const refQuery = REF_PATTERN.test(trimmed) ? trimmed.toUpperCase() : null;
  const docRef = refQuery !== null && DOC_REF_PATTERN.test(refQuery) && onOpenDoc !== undefined ? refQuery : null;
  const taskRef = refQuery !== null && !DOC_REF_PATTERN.test(refQuery) ? refQuery : null;
  const exactRef = docRef !== null ? docs.some((doc) => doc.ref === docRef) : taskRef !== null && tasks.some((task) => task.ref === taskRef);
  const showRef =
    (docRef !== null || taskRef !== null) && !exactRef && (docRef !== null ? foundDocs.length === 0 : foundTasks.length === 0);
  const found = foundTasks.length > 0 || foundDocs.length > 0;
  const showDegraded = degraded && searching && !waiting && !failed;
  const hasAbove =
    (!searching && recent.length > 0) || showRef || waiting || failed || found || foundLists.length > 0 || showDegraded;
  const nothing =
    !waiting && !failed && !showRef && searching && !found && foundLists.length === 0 && foundActions.length === 0;
  const highlightItems = [
    ...(!searching ? recent.map((item) => (item.kind === 'task' ? `task:${item.ref}` : `list:${item.id}`)) : []),
    ...(showRef ? [`open-ref:${docRef ?? taskRef ?? ''}`] : []),
    ...(failed && onRetry ? ['retry'] : []),
    ...foundTasks.map((task) => `task:${task.ref}`),
    ...foundDocs.map((doc) => `doc:${doc.ref}`),
    ...foundLists.map((list) => `list:${list.id}`),
    ...(searching ? ['search-all'] : []),
    ...foundActions.map((action) => `action:${action.id}`),
  ];
  const highlighted = paletteHighlightValue(highlight, highlightItems);

  return (
    <CommandDialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) setQuery('');
      }}
      title={m.shell.commandPalette}
      description={m.shell.paletteDescription}
      commandProps={{
        shouldFilter: false,
        label: m.shell.commandPalette,
        value: highlighted,
        onValueChange: (next) => {
          setHighlight((current) => paletteHighlightMove(current, highlightItems, next));
        },
      }}
    >
      <CommandInput
        placeholder={m.shell.palettePlaceholder}
        value={query}
        onValueChange={setQuery}
      />
      <CommandList className="max-h-96">
        {nothing ? (
          <div role="status" className="flex flex-col items-center gap-1 px-4 pt-6 pb-4 text-center">
            <FileQuestionIcon aria-hidden className="size-5 text-muted-foreground" />
            <p className="text-sm font-semibold text-foreground">{m.shell.paletteNothing({ query: trimmed })}</p>
            <p className="text-xs text-muted-foreground">
              {m.shell.paletteNothingHint}
            </p>
          </div>
        ) : null}

        {!searching && recent.length > 0 ? (
          <CommandGroup heading={m.shell.paletteRecent}>
            {recent.map((item) =>
              item.kind === 'task' ? (
                <TaskItem
                  key={`t:${item.ref}`}
                  task={item}
                  onSelect={() => {
                    run(() => {
                      onOpenTask(item.ref);
                    });
                  }}
                />
              ) : (
                <ListItem
                  key={`l:${item.id}`}
                  list={item}
                  onSelect={() => {
                    run(() => {
                      onOpenList(item.id);
                    });
                  }}
                />
              ),
            )}
          </CommandGroup>
        ) : null}

        {showRef ? (
          <CommandGroup heading={m.shell.paletteRef}>
            <CommandItem
              value={`open-ref:${docRef ?? taskRef ?? ''}`}
              onSelect={() => {
                run(() => {
                  if (docRef !== null) onOpenDoc?.(docRef);
                  else if (taskRef !== null) onOpenTask(taskRef);
                });
              }}
            >
              <CornerDownLeftIcon />
              <span>{m.common.open}</span>
              <RefChip code={docRef ?? taskRef ?? ''} />
            </CommandItem>
          </CommandGroup>
        ) : null}

        {waiting && !found ? (
          <div role="status" className="flex items-center gap-2 px-3 py-3 text-sm text-muted-foreground">
            <LoaderCircleIcon aria-hidden className="size-4 animate-spin" />
            {m.shell.paletteSearching}
          </div>
        ) : null}

        {failed ? (
          <CommandGroup heading={m.shell.paletteTasksAndDocs}>
            <div role="alert" className="flex items-start gap-2 px-2 py-2 text-sm">
              <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
              <p className="text-muted-foreground">
                <RichMessage text={m.shell.paletteFailed} marks={{ strong: (children) => <span className="font-semibold text-foreground">{children}</span> }} />
              </p>
            </div>
            {onRetry ? (
              <CommandItem value="retry" onSelect={onRetry}>
                <RotateCwIcon />
                <span>{m.common.tryAgain}</span>
              </CommandItem>
            ) : null}
          </CommandGroup>
        ) : null}

        {foundTasks.length > 0 ? (
          <CommandGroup heading={m.shell.paletteTasks}>
            {foundTasks.map((task) => (
              <TaskItem
                key={task.ref}
                task={task}
                onSelect={() => {
                  run(() => {
                    onOpenTask(task.ref);
                  });
                }}
              />
            ))}
          </CommandGroup>
        ) : null}

        {foundDocs.length > 0 ? (
          <CommandGroup heading={m.shell.docs}>
            {foundDocs.map((doc) => (
              <DocItem
                key={doc.ref}
                doc={doc}
                onSelect={() => {
                  run(() => {
                    onOpenDoc?.(doc.ref);
                  });
                }}
              />
            ))}
          </CommandGroup>
        ) : null}

        {foundLists.length > 0 ? (
          <CommandGroup heading={m.shell.paletteLists}>
            {foundLists.map((list) => (
              <ListItem
                key={list.id}
                list={list}
                onSelect={() => {
                  run(() => {
                    onOpenList(list.id);
                  });
                }}
              />
            ))}
          </CommandGroup>
        ) : null}

        {showDegraded ? (
          <div role="status" className="flex items-start gap-2 px-3 py-2 text-xs text-muted-foreground">
            <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <p>{PALETTE_DEGRADED}</p>
          </div>
        ) : null}

        {hasAbove && !nothing ? <CommandSeparator /> : null}

        <CommandGroup heading={m.shell.paletteActions}>
          {searching ? (
            <CommandItem
              value="search-all"
              onSelect={() => {
                run(() => {
                  onOpenSearch(trimmed);
                });
              }}
            >
              <SearchIcon />
              <span className="min-w-0 flex-1 truncate">
                <RichMessage text={m.shell.paletteSearchAll} marks={{ query: () => <span className="font-semibold">“{trimmed}”</span> }} />
              </span>
            </CommandItem>
          ) : null}
          {foundActions.map((action) => (
            <CommandItem
              key={action.id}
              value={`action:${action.id}`}
              onSelect={() => {
                run(action.run);
              }}
            >
              {action.icon}
              <span className="min-w-0 flex-1 truncate">{action.label}</span>
              {action.hint ? <CommandShortcut>{action.hint}</CommandShortcut> : null}
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
      <div className="hidden items-center gap-4 border-t border-border px-3 py-2 text-xs text-muted-foreground sm:flex">
        <span className="flex items-center gap-1.5">
          <KbdGroup>
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
          </KbdGroup>
          {m.shell.paletteNavigate}
        </span>
        <span className="flex items-center gap-1.5">
          <Kbd>{m.common.keyEnter}</Kbd>
          {m.shell.paletteOpen}
        </span>
        <span className="flex items-center gap-1.5">
          <Kbd>{m.common.keyEsc}</Kbd>
          {m.shell.paletteClose}
        </span>
      </div>
    </CommandDialog>
  );
}

export { CommandPalette, type CommandPaletteProps };
