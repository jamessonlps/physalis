import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { LinkIcon, NetworkIcon } from 'lucide-react';
import { lazy, Suspense, useState, type ReactNode } from 'react';

import { Button } from '#components/button';
import { ConfirmDialog } from '#components/confirm-dialog';
import { AppLink } from '#components/link';
import { Input } from '#components/input';
import { RichMessage } from '#components/rich-message';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '#components/sheet';
import { Skeleton } from '#components/skeleton';
import { ActorAvatar, actorLabel } from '#domain/actor-avatar';
import { AttachmentDropzone } from '#domain/attachment-dropzone';
import { AttachmentList } from '#domain/attachment-list';
import { DocActionsMenu } from '#domain/doc-actions-menu';
import { AgentEditingNotice, DocPeers, DocPresence } from '#domain/doc-presence';
import { DocVersionList, type DocVersionListProps } from '#domain/doc-version-list';
import { DocVersionView, type DocVersionViewProps } from '#domain/doc-version-view';
import { EmptyState } from '#domain/empty-state';
import { MarkdownText } from '#domain/markdown';
import { SourceBadge } from '#domain/source-badge';
import { TagChips } from '#domain/tag-chip';
import type { DocScreenEditor } from '#lib/doc-block-editor';
import {
  DELETE_DOC_CONFIRM_LABEL,
  DELETE_DOC_TITLE,
  DOC_UNAVAILABLE_ARCHIVED_LINK,
  DOC_UNAVAILABLE_TITLE,
  DOC_UNAVAILABLE_TRASH_LINK,
  deleteDocDescription,
  docUnavailableDescription,
} from '#lib/doc-lifecycle';
import { DOC_VERSIONS_DESCRIPTION, DOC_VERSIONS_TITLE } from '#lib/doc-versions';
import { referencesButton } from '#lib/references';
import type { DocDetail, LinkDestination, PathSegment } from '#lib/domain';
import { formatDateTime, formatRelativeTime } from '#lib/format';
import { focusRing } from '#lib/styles';
import { agentEditors, readingMinutes } from '#lib/workspace';
import type { BreadcrumbItem } from '#patterns/breadcrumb';
import { Page } from '#patterns/page';
import { PageHeader } from '#patterns/page-header';

import { ReferencesPanel, type DocScreenReferences } from './doc/references-panel';

export type { DocScreenReferences } from './doc/references-panel';

export type DocScreenState = 'loading' | 'ready' | 'error' | 'not-found';

export interface DocScreenVersions {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  list: Omit<DocVersionListProps, 'now' | 'readOnly'>;
  view: Omit<DocVersionViewProps, 'now' | 'readOnly'> | null;
  readOnly?: boolean;
}

export interface DocScreenProps {
  state: DocScreenState;
  /** Required when state is ready. */
  doc?: DocDetail | null;
  /** Id requested in the URL, used in the missing-doc message. */
  requestedId?: string;
  /** Now (ISO 8601). */
  now: string;
  /** Renames the doc by its title; without this function, the title is just text. */
  onRename?: (title: string) => void;
  onCopyLink?: () => void;
  /**
   * Archives the doc, without confirmation. With this function and `onDelete`, the header gets the "More actions" menu, with
   * "Archive" and, separated, "Delete" in red. The container shows the toast with "Undo" and leaves the page.
   */
  onArchive?: () => void;
  /** Moves the doc to the "Trash", after the confirmation the screen opens ("Delete this doc?"). */
  onDelete?: () => void;
  /** The "More actions" menu open on mount (for stories). */
  defaultMenuOpen?: boolean;
  /** Opens a task cited in the text (refs such as TASK-123 become a RefChip). */
  onOpenTask?: (ref: string) => void;
  /** Opens a doc cited in the text (refs such as DOC-3 become a RefChip). */
  onOpenDoc?: (ref: string) => void;
  /** The block editor; without it, the screen shows the doc text read-only. */
  editor?: DocScreenEditor;
  /** Dropping or choosing files; with this function, the doc gains the drop zone. */
  onUploadFiles?: (files: File[]) => void;
  onRetryUpload?: (id: string) => void;
  onRemoveAttachment?: (id: string) => void;
  onRetry?: () => void;
  /** The Obsidian import exists in this mode (default `true`); without it, the blank doc does not offer to import. */
  importsAvailable?: boolean;
  /**
   * The version history: with it, the "More actions" menu gets "Version history" and the "changed N ago" of the header
   * becomes a button that opens it. Without it, the screen stays as it was.
   */
  versions?: DocScreenVersions;
  /**
   * The doc's references: with it, the header gets the "References" button (with the count) that opens the side panel
   * with the tasks linked, what mentions the doc and what it mentions. Without it, the screen stays as it was.
   */
  references?: DocScreenReferences;
}

function VersionsPanel({ versions, now }: { versions: DocScreenVersions; now: string }) {
  const readOnly = versions.readOnly ?? false;
  return (
    <Sheet open={versions.open} onOpenChange={versions.onOpenChange}>
      <SheetContent side="right" className="sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{DOC_VERSIONS_TITLE}</SheetTitle>
          <SheetDescription>{DOC_VERSIONS_DESCRIPTION}</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
          {versions.view ? <DocVersionView {...versions.view} now={now} readOnly={readOnly} /> : <DocVersionList {...versions.list} now={now} readOnly={readOnly} />}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function destinationOf(segment: PathSegment): LinkDestination {
  return segment.kind === 'list' ? { kind: 'list', listId: segment.id } : { kind: 'docs', location: { kind: segment.kind, id: segment.id } };
}

function EditableTitle({ title, onRename }: { title: string; onRename?: ((title: string) => void) | undefined }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  if (!onRename) return <>{title}</>;

  function commit() {
    const next = draft.trim();
    if (next !== '' && next !== title) onRename?.(next);
    setEditing(false);
  }

  if (editing) {
    return (
      <Input
        autoFocus
        aria-label={m.docs.titleInput}
        className="h-auto w-full min-w-64 px-2 py-0.5 text-2xl font-bold tracking-tight sm:min-w-96 sm:text-3xl"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            setEditing(false);
          }
        }}
      />
    );
  }
  return (
    <button
      type="button"
      title={m.docs.renameHint}
      onClick={() => {
        setDraft(title);
        setEditing(true);
      }}
      className={cn('-mx-2 cursor-text rounded-md px-2 text-left transition-colors duration-fast hover:bg-accent/60', focusRing)}
    >
      {title}
    </button>
  );
}

function HeaderActions({
  docRef,
  onCopyLink,
  onArchive,
  onDelete,
  onOpenHistory,
  references,
  defaultMenuOpen,
}: {
  docRef: string;
  references: DocScreenReferences | undefined;
  onCopyLink: (() => void) | undefined;
  onArchive: (() => void) | undefined;
  onDelete: (() => void) | undefined;
  onOpenHistory: (() => void) | undefined;
  defaultMenuOpen: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const button = referencesButton(references);
  return (
    <div className="flex items-center gap-1.5">
      {references && button ? (
        <Button
          variant="outline"
          size="sm"
          data-slot="doc-open-references"
          onClick={() => {
            references.onOpenChange(true);
          }}
        >
          <NetworkIcon />
          {button.label}
          {button.count !== null ? <span className="text-xs text-muted-foreground tabular-nums">{button.count}</span> : null}
        </Button>
      ) : null}
      {onCopyLink ? (
        <Button variant="outline" size="sm" onClick={onCopyLink}>
          <LinkIcon />
          {m.docs.copyLink}
        </Button>
      ) : null}
      {onArchive && onDelete ? (
        <>
          <DocActionsMenu
            docRef={docRef}
            defaultOpen={defaultMenuOpen}
            {...(onOpenHistory ? { onOpenHistory } : {})}
            onArchive={onArchive}
            onDelete={() => {
              setConfirming(true);
            }}
          />
          <ConfirmDialog
            open={confirming}
            onOpenChange={setConfirming}
            title={DELETE_DOC_TITLE}
            description={deleteDocDescription()}
            confirmLabel={DELETE_DOC_CONFIRM_LABEL}
            onConfirm={() => {
              setConfirming(false);
              onDelete();
            }}
          />
        </>
      ) : null}
    </div>
  );
}

function Meta({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-xs font-semibold text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm text-foreground">{children}</dd>
    </div>
  );
}

function BlankDoc({ importsAvailable }: { importsAvailable: boolean }) {
  return (
    <EmptyState
      kind="empty"
      title={m.docs.blankTitle}
      description={
        importsAvailable ? m.docs.blankWithImport : m.docs.blankWithoutImport
      }
      action={
        importsAvailable ? (
          <Button asChild variant="outline">
            <AppLink to={{ kind: 'obsidian-import' }}>{m.docs.importFromObsidian}</AppLink>
          </Button>
        ) : null
      }
    />
  );
}

function DocSkeleton() {
  return (
    <div aria-busy className="mx-auto flex w-full max-w-page-reading flex-col gap-4 px-4 pt-5 sm:px-6">
      <Skeleton className="h-3 w-48" />
      <Skeleton className="h-9 w-2/3" />
      <Skeleton className="h-4 w-1/2" />
      <div className="mt-6 flex flex-col gap-3">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-11/12" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="mt-4 h-6 w-1/3" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-5/6" />
      </div>
      <span className="sr-only">{m.docs.loadingDoc}</span>
    </div>
  );
}

const LazyDocBlockPanel = lazy(() => import('#domain/doc-block-editor/doc-block-panel').then((module) => ({ default: module.DocBlockPanel })));

function PanelSkeleton() {
  return (
    <div aria-busy className="flex flex-col gap-3">
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-11/12" />
      <Skeleton className="h-4 w-3/4" />
      <span className="sr-only">{m.docs.loadingText}</span>
    </div>
  );
}

export function DocScreen({
  state,
  doc = null,
  requestedId,
  now,
  onRename,
  onCopyLink,
  onArchive,
  onDelete,
  defaultMenuOpen = false,
  onOpenTask,
  onOpenDoc,
  editor,
  onUploadFiles,
  onRetryUpload,
  onRemoveAttachment,
  onRetry,
  importsAvailable = true,
  versions,
  references,
}: DocScreenProps) {
  if (state === 'loading') return <DocSkeleton />;

  if (state === 'error') {
    return (
      <Page width="reading">
        <EmptyState
          kind="error"
          title={m.docs.openErrorTitle}
          description={m.docs.loadErrorDescription}
          action={
            onRetry ? (
              <Button variant="outline" onClick={onRetry}>
                {m.common.tryAgain}
              </Button>
            ) : null
          }
        />
      </Page>
    );
  }

  if (state === 'not-found' || doc === null) {
    return (
      <Page width="reading">
        <EmptyState
          kind="no-results"
          title={DOC_UNAVAILABLE_TITLE}
          description={docUnavailableDescription(requestedId)}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button asChild variant="outline">
                <AppLink to={{ kind: 'archived' }}>{DOC_UNAVAILABLE_ARCHIVED_LINK}</AppLink>
              </Button>
              <Button asChild variant="outline">
                <AppLink to={{ kind: 'trash' }}>{DOC_UNAVAILABLE_TRASH_LINK}</AppLink>
              </Button>
            </div>
          }
        />
      </Page>
    );
  }

  const agents = agentEditors(doc.editors);
  const blank = doc.contentMd.trim() === '';
  const breadcrumb: BreadcrumbItem[] = doc.location.map((segment) => ({ label: segment.name, to: destinationOf(segment) }));
  const minutes = readingMinutes(doc.wordCount);
  const openRef =
    onOpenTask || onOpenDoc
      ? (ref: string) => {
          if (ref.startsWith('DOC-')) onOpenDoc?.(ref);
          else onOpenTask?.(ref);
        }
      : undefined;

  const openHistory = versions
    ? () => {
        versions.onOpenChange(true);
      }
    : undefined;
  const updatedLine = (
    <>
      <ActorAvatar actor={doc.updatedBy} size="xs" withTooltip={false} />
      <span>
        <RichMessage
          text={m.docs.updatedBy}
          marks={{
            name: () =>
              doc.updatedBy.kind === 'agent' ? m.docs.agentName({ name: actorLabel(doc.updatedBy) }) : actorLabel(doc.updatedBy),
            time: () => (
              <time dateTime={doc.updatedAt} title={formatDateTime(doc.updatedAt)}>
                {formatRelativeTime(doc.updatedAt, now)}
              </time>
            ),
          }}
        />
      </span>
    </>
  );

  return (
    <Page
      width="reading"
      header={
        <PageHeader
          breadcrumb={breadcrumb}
          title={<EditableTitle key={doc.id} title={doc.title} onRename={onRename} />}
          actions={
            onCopyLink || references || (onArchive && onDelete) ? (
              <HeaderActions
                docRef={doc.id}
                references={references}
                onCopyLink={onCopyLink}
                onArchive={onArchive}
                onDelete={onDelete}
                onOpenHistory={openHistory}
                defaultMenuOpen={defaultMenuOpen}
              />
            ) : null
          }
        >
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm text-muted-foreground">
            <DocPresence editors={doc.editors} />
            <DocPeers peers={editor?.peers ?? []} />
            {openHistory ? (
              <button
                type="button"
                data-slot="doc-open-history"
                title={DOC_VERSIONS_TITLE}
                onClick={openHistory}
                className={cn('-mx-1 inline-flex items-center gap-1.5 rounded-md px-1 transition-colors duration-fast hover:bg-accent/60 hover:text-foreground', focusRing)}
              >
                {updatedLine}
              </button>
            ) : (
              <span className="inline-flex items-center gap-1.5">{updatedLine}</span>
            )}
            {doc.source ? <SourceBadge source={doc.source} /> : null}
          </div>
        </PageHeader>
      }
    >
      <div className="flex flex-col gap-10">
        <article aria-label={doc.title} className="flex min-w-0 flex-col gap-5">
          {agents.length > 0 ? <AgentEditingNotice editors={doc.editors} /> : null}
          {editor ? (
            <Suspense fallback={<PanelSkeleton />}>
              <LazyDocBlockPanel doc={doc} editor={editor} onOpenRef={openRef} onOpenTask={onOpenTask} onOpenDoc={onOpenDoc} />
            </Suspense>
          ) : blank ? (
            <BlankDoc importsAvailable={importsAvailable} />
          ) : (
            <MarkdownText variant="doc" refs docRefs {...(openRef ? { onOpenRef: openRef } : {})}>
              {doc.contentMd}
            </MarkdownText>
          )}
        </article>

        <aside aria-label={m.docs.about} className="flex w-full flex-col gap-5">
          <dl className="grid gap-4 border-t border-border pt-4 sm:grid-cols-2 @lg:grid-cols-3">
            <Meta label={m.docs.metaLocation}>
              <span className="break-words">{doc.location.map((segment) => segment.name).join(' › ')}</span>
            </Meta>
            <Meta label={m.docs.metaCreated}>
              <span className="inline-flex flex-wrap items-center gap-1.5">
                <ActorAvatar actor={doc.createdBy} size="xs" withTooltip={false} />
                {doc.createdBy.kind === 'agent' ? m.docs.agentName({ name: actorLabel(doc.createdBy) }) : actorLabel(doc.createdBy)}
              </span>
              <span className="block text-xs text-muted-foreground">{formatDateTime(doc.createdAt)}</span>
            </Meta>
            <Meta label={m.docs.metaSize}>
              {blank ? (
                <span className="text-muted-foreground">{m.docs.metaNoText}</span>
              ) : (
                <>
                  {m.docs.words({ count: doc.wordCount })}
                  <span className="block text-xs text-muted-foreground">{m.docs.reading({ minutes })}</span>
                </>
              )}
            </Meta>
            {doc.tags.length > 0 ? (
              <Meta label={m.docs.metaTags}>
                <TagChips tags={doc.tags} max={6} className="flex-wrap" />
              </Meta>
            ) : null}
            {doc.source ? (
              <Meta label={m.docs.metaSource}>
                <SourceBadge source={doc.source} variant="full" />
                <span className="mt-1 block text-xs text-muted-foreground">{m.docs.importedAt({ time: formatDateTime(doc.source.importedAt) })}</span>
              </Meta>
            ) : null}
          </dl>

          {doc.attachments.length > 0 || onUploadFiles ? (
            <section aria-labelledby="doc-attachments" className="flex flex-col gap-3 border-t border-border pt-4">
              <h2 id="doc-attachments" className="text-xs font-semibold text-muted-foreground">
                {m.docs.attachments}
              </h2>
              {doc.attachments.length > 0 ? (
                <AttachmentList
                  attachments={doc.attachments}
                  now={now}
                  {...(onRemoveAttachment ? { onRemove: onRemoveAttachment } : {})}
                  {...(onRetryUpload ? { onRetry: onRetryUpload } : {})}
                />
              ) : null}
              {onUploadFiles ? <AttachmentDropzone onFiles={onUploadFiles} /> : null}
            </section>
          ) : null}
        </aside>
      </div>
      {versions ? <VersionsPanel versions={versions} now={now} /> : null}
      {references ? <ReferencesPanel references={references} onOpenTask={onOpenTask} onOpenDoc={onOpenDoc} /> : null}
    </Page>
  );
}
