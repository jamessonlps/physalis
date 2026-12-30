import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { ChevronsDownUpIcon, ChevronsUpDownIcon, FilePlusIcon, FileTextIcon, SearchIcon, XIcon } from 'lucide-react';

import { Button } from '#components/button';
import { Input } from '#components/input';
import { AppLink } from '#components/link';
import { RichMessage } from '#components/rich-message';
import { Skeleton } from '#components/skeleton';
import { ActorAvatar, actorLabel } from '#domain/actor-avatar';
import { DocPresence } from '#domain/doc-presence';
import { EmptyState } from '#domain/empty-state';
import { SourceBadge } from '#domain/source-badge';
import type { DocSummary, LinkDestination, PathSegment, ScreenState, SpaceNode } from '#lib/domain';
import { formatRelativeTime } from '#lib/format';
import { focusRing } from '#lib/styles';
import { Page } from '#patterns/page';
import { PageHeader } from '#patterns/page-header';
import type { BreadcrumbItem } from '#patterns/breadcrumb';

import { OutlineSpace } from './docs/outline-space';
import { useDocsOutline, type DocsOutline } from './docs/use-docs-outline';

export interface DocsScreenProps {
  state: ScreenState;
  /** Where the docs live ("Space › Folder › List"); empty shows the docs of the whole workspace. */
  location: PathSegment[];
  /** The spaces with their folders and lists, in the order of the sidebar: with an empty `location`, the docs are grouped by them. */
  spaces: SpaceNode[];
  /** The docs of the location, already filtered by the search. */
  docs: DocSummary[];
  /** How many docs the location has, without the search, to tell "no docs" apart from "nothing found". */
  total: number;
  query: string;
  onQueryChange: (query: string) => void;
  /** Now (ISO 8601), for "5 min ago". */
  now: string;
  /** Creates a blank doc in this location; without this function, the button does not appear. */
  onCreateDoc?: () => void;
  onRetry?: () => void;
  /** The Obsidian import exists in this mode (default `true`); without it, the empty list does not offer or mention importing. */
  importsAvailable?: boolean;
  /** Keys of the groups that start the other way around, such as `folder:f-intake` open or `space:sp-work` collapsed (for stories). */
  defaultToggled?: readonly string[];
}

const NOTHING_TOGGLED: readonly string[] = [];

const LOCATION_DESCRIPTION = { space: m.docs.inSpace, folder: m.docs.inFolder, list: m.docs.inList } as const;

function destinationOf(segment: PathSegment): LinkDestination {
  return segment.kind === 'list' ? { kind: 'list', listId: segment.id } : { kind: 'docs', location: { kind: segment.kind, id: segment.id } };
}

function DocRow({ doc, now }: { doc: DocSummary; now: string }) {
  const agentWriting = doc.editors.some((editor) => editor.actor.kind === 'agent');
  return (
    <li data-slot="doc-row" className="relative flex flex-wrap items-start gap-x-4 gap-y-2 border-b border-border py-3 pl-1">
      <span aria-hidden className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-sm bg-secondary text-muted-foreground">
        <FileTextIcon className="size-4" />
      </span>
      <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <AppLink
            to={{ kind: 'doc', docId: doc.id }}
            className={cn('min-w-0 rounded-xs text-lg font-bold break-words text-foreground hover:underline hover:decoration-border hover:underline-offset-4 after:absolute after:inset-0', focusRing)}
          >
            {doc.title}
          </AppLink>
          {doc.source ? <SourceBadge source={doc.source} className="relative" /> : null}
        </p>
        {doc.excerpt === '' ? (
          <p className="text-sm text-muted-foreground">{m.docs.excerptEmpty}</p>
        ) : (
          <p className="line-clamp-2 text-sm text-pretty text-muted-foreground">{doc.excerpt}</p>
        )}
        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <ActorAvatar actor={doc.updatedBy} size="xs" withTooltip={false} />
          <span>
            <RichMessage
              text={m.docs.updatedBy}
              marks={{
                name: () =>
                  doc.updatedBy.kind === 'agent' ? m.docs.agentName({ name: actorLabel(doc.updatedBy) }) : actorLabel(doc.updatedBy),
                time: () => <time dateTime={doc.updatedAt}>{formatRelativeTime(doc.updatedAt, now)}</time>,
              }}
            />
          </span>
          <span aria-hidden>·</span>
          <span>{m.docs.words({ count: doc.wordCount })}</span>
        </p>
      </div>
      {agentWriting || doc.editors.length > 0 ? <DocPresence editors={doc.editors} className="relative shrink-0 text-xs" /> : null}
    </li>
  );
}

function OutlineControls({ outline }: { outline: DocsOutline }) {
  const found = m.docs.count({ count: outline.groups.reduce((sum, group) => sum + group.total, 0) });
  return (
    <>
      <p role="status" className="flex-1 text-sm whitespace-nowrap text-muted-foreground tabular-nums">
        {outline.term === '' ? null : outline.groups.length === 0 ? found : m.docs.foundIn({ docs: found, count: outline.groups.length })}
      </p>
      {outline.groups.length === 0 ? null : (
        <div className="-mr-2 flex items-center">
          <Button variant="ghost" size="sm" onClick={outline.expandAll}>
            <ChevronsUpDownIcon />
            {m.myWork.expandAll}
          </Button>
          <Button variant="ghost" size="sm" onClick={outline.collapseFolders}>
            <ChevronsDownUpIcon />
            {m.docs.collapseFolders}
          </Button>
        </div>
      )}
    </>
  );
}

function OutlineSkeleton() {
  return (
    <div aria-busy>
      <div className="flex min-h-11 items-center gap-2 border-b border-foreground pl-5.5">
        <Skeleton className="size-6" />
        <Skeleton className="h-5 w-32" />
      </div>
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} className="ml-4 flex min-h-row items-center gap-1.5 border-b border-border pr-2 pl-1.5">
          <Skeleton className="size-4" />
          <Skeleton className="h-4 w-1/2" />
          <span className="flex-1" />
          <Skeleton className="h-3.5 w-24" />
        </div>
      ))}
      <span className="sr-only">{m.docs.listLoading}</span>
    </div>
  );
}

function ListSkeleton() {
  return (
    <ul className="border-t border-border" aria-busy>
      {Array.from({ length: 5 }, (_, index) => (
        <li key={index} className="flex items-start gap-4 border-b border-border py-3">
          <Skeleton className="size-8" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-5 w-1/2" />
            <Skeleton className="h-3.5 w-5/6" />
            <Skeleton className="h-3 w-1/3" />
          </div>
        </li>
      ))}
      <span className="sr-only">{m.docs.listLoading}</span>
    </ul>
  );
}

export function DocsScreen({
  state,
  location,
  spaces,
  docs,
  total,
  query,
  onQueryChange,
  now,
  onCreateDoc,
  onRetry,
  importsAvailable = true,
  defaultToggled = NOTHING_TOGGLED,
}: DocsScreenProps) {
  const outline = useDocsOutline(spaces, docs, query, defaultToggled);
  const last = location[location.length - 1];
  const parents: BreadcrumbItem[] = location.slice(0, -1).map((segment) => ({ label: segment.name, to: destinationOf(segment) }));
  const create = onCreateDoc ? (
    <Button onClick={onCreateDoc}>
      <FilePlusIcon />
      {m.docs.newDoc}
    </Button>
  ) : null;
  return (
    <Page
      width="content"
      busy={state === 'loading'}
      header={
        <PageHeader
          title={last ? m.docs.docsIn({ name: last.name }) : m.docs.allDocs}
          breadcrumb={parents}
          meta={state === 'ready' && total > 0 ? m.docs.count({ count: total }) : undefined}
          description={last ? LOCATION_DESCRIPTION[last.kind] : undefined}
          actions={state === 'ready' && total > 0 ? create : null}
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className="relative w-full max-w-sm">
              <SearchIcon aria-hidden className="pointer-events-none absolute top-2 left-2.5 size-4 text-muted-foreground" />
              <Input
                aria-label={m.docs.searchLabel}
                placeholder={m.docs.searchPlaceholder}
                className="pr-8 pl-8"
                value={query}
                disabled={state !== 'ready' && query === ''}
                onChange={(event) => {
                  onQueryChange(event.target.value);
                }}
              />
              {query !== '' ? (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={m.docs.clearSearch}
                  className="absolute top-1 right-1 text-muted-foreground"
                  onClick={() => {
                    onQueryChange('');
                  }}
                >
                  <XIcon />
                </Button>
              ) : null}
            </div>
            {state === 'ready' && !last && total > 0 ? <OutlineControls outline={outline} /> : null}
          </div>
        </PageHeader>
      }
    >
      {state === 'loading' ? last ? <ListSkeleton /> : <OutlineSkeleton /> : null}

      {state === 'error' ? (
        <EmptyState
          kind="error"
          title={m.docs.listErrorTitle}
          description={m.docs.listErrorDescription}
          action={
            onRetry ? (
              <Button variant="outline" onClick={onRetry}>
                {m.common.tryAgain}
              </Button>
            ) : null
          }
        />
      ) : null}

      {state === 'ready' && total === 0 ? (
        <EmptyState
          kind="empty"
          title={last ? m.docs.emptyIn({ name: last.name }) : m.docs.emptyAll}
          description={
            importsAvailable ? m.docs.emptyWithImport : m.docs.emptyWithoutImport
          }
          action={
            <span className="flex flex-wrap justify-center gap-2">
              {create}
              {importsAvailable ? (
                <Button asChild variant="outline">
                  <AppLink to={{ kind: 'obsidian-import' }}>{m.docs.seeImports}</AppLink>
                </Button>
              ) : null}
            </span>
          }
        />
      ) : null}

      {state === 'ready' && total > 0 && docs.length === 0 ? (
        <EmptyState
          kind="no-results"
          title={m.docs.noMatchTitle}
          description={m.docs.noMatchDescription}
          action={
            <Button
              variant="outline"
              onClick={() => {
                onQueryChange('');
              }}
            >
              {m.docs.clearSearch}
            </Button>
          }
        />
      ) : null}

      {state === 'ready' && docs.length > 0 && last ? (
        <ul className="border-t border-border">
          {docs.map((doc) => (
            <DocRow key={doc.id} doc={doc} now={now} />
          ))}
        </ul>
      ) : null}

      {state === 'ready' && docs.length > 0 && !last
        ? outline.groups.map((group) => <OutlineSpace key={group.key} group={group} outline={outline} now={now} />)
        : null}
    </Page>
  );
}
