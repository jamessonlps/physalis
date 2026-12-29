import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { FilePlusIcon, FileTextIcon, SearchIcon, XIcon } from 'lucide-react';

import { Button } from '#components/button';
import { Input } from '#components/input';
import { AppLink } from '#components/link';
import { RichMessage } from '#components/rich-message';
import { Skeleton } from '#components/skeleton';
import { ActorAvatar, actorLabel } from '#domain/actor-avatar';
import { DocPresence } from '#domain/doc-presence';
import { EmptyState } from '#domain/empty-state';
import { SourceBadge } from '#domain/source-badge';
import type { DocSummary, LinkDestination, PathSegment, ScreenState } from '#lib/domain';
import { formatRelativeTime } from '#lib/format';
import { focusRing } from '#lib/styles';
import { Page } from '#patterns/page';
import { PageHeader } from '#patterns/page-header';
import type { BreadcrumbItem } from '#patterns/breadcrumb';

export interface DocsScreenProps {
  state: ScreenState;
  /** Where the docs live ("Space › Folder › List"); empty shows the docs of the whole workspace. */
  location: PathSegment[];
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
}

const LOCATION_DESCRIPTION = { space: m.docs.inSpace, folder: m.docs.inFolder, list: m.docs.inList } as const;

function destinationOf(segment: PathSegment): LinkDestination {
  return segment.kind === 'list' ? { kind: 'list', listId: segment.id } : { kind: 'docs', location: { kind: segment.kind, id: segment.id } };
}

function DocRow({ doc, showLocation, now }: { doc: DocSummary; showLocation: boolean; now: string }) {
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
          {showLocation ? <span className="truncate">{doc.location.map((segment) => segment.name).join(' › ')}</span> : null}
          {showLocation ? <span aria-hidden>·</span> : null}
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

export function DocsScreen({
  state,
  location,
  docs,
  total,
  query,
  onQueryChange,
  now,
  onCreateDoc,
  onRetry,
  importsAvailable = true,
}: DocsScreenProps) {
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
          description={
            last ? LOCATION_DESCRIPTION[last.kind] : m.docs.inEverywhere
          }
          actions={state === 'ready' && total > 0 ? create : null}
        >
          <div className="relative max-w-sm">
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
        </PageHeader>
      }
    >
      {state === 'loading' ? (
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
      ) : null}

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

      {state === 'ready' && docs.length > 0 ? (
        <ul className="border-t border-border">
          {docs.map((doc) => (
            <DocRow key={doc.id} doc={doc} showLocation={location.length === 0} now={now} />
          ))}
        </ul>
      ) : null}
    </Page>
  );
}
