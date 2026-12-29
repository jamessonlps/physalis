import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { ArrowLeftIcon, CircleAlertIcon, HistoryIcon } from 'lucide-react';
import { useState } from 'react';

import { Button } from '#components/button';
import { ConfirmDialog } from '#components/confirm-dialog';
import { Skeleton } from '#components/skeleton';
import { Tabs, TabsList, TabsTrigger } from '#components/tabs';
import { ActorAvatar, actorLabel } from '#domain/actor-avatar';
import { EmptyState } from '#domain/empty-state';
import { MarkdownText } from '#domain/markdown';
import {
  DOC_VERSION_BACK_LABEL,
  DOC_VERSION_COMPARE_CURRENT_LABEL,
  DOC_VERSION_COMPARE_PREVIOUS_LABEL,
  DOC_VERSION_CURRENT_SIDE,
  DOC_VERSION_ERROR_TITLE,
  DOC_VERSION_NO_DIFFERENCE_CURRENT,
  DOC_VERSION_NO_DIFFERENCE_PREVIOUS,
  DOC_VERSION_RESTORE_CONFIRM_DESCRIPTION,
  DOC_VERSION_RESTORE_CONFIRM_LABEL,
  DOC_VERSION_RESTORE_CONFIRM_TITLE,
  DOC_VERSION_RESTORE_HUNK_LABEL,
  DOC_VERSION_RESTORE_LABEL,
  DOC_VERSION_RESTORING_LABEL,
  DOC_VERSION_RETRY_LABEL,
  DOC_VERSION_TEXT_HEADING,
  DOC_VERSION_VERSION_SIDE,
  DOC_VERSIONS_ERROR_DESCRIPTION,
  canRestoreHunk,
  canRestoreVersion,
  docVersionDiffLines,
  docVersionRefusalText,
  docVersionTime,
  isRestoring,
} from '#lib/doc-versions';
import type { DocVersionCompareMode, DocVersionDetail, DocVersionHunkView, DocVersionRestoreState } from '#lib/domain';

interface DocVersionViewProps {
  state: 'loading' | 'ready' | 'error';
  detail?: DocVersionDetail | null;
  now: string;
  /** The comparison shown: "What changed" (default) or "Compare with current". */
  compare: DocVersionCompareMode;
  onCompareChange: (compare: DocVersionCompareMode) => void;
  restore: DocVersionRestoreState;
  /** The doc cannot be edited now: no restore buttons. */
  readOnly?: boolean;
  /** Restores the whole version, after the confirmation the view opens. */
  onRestoreVersion: () => void;
  /** Restores one passage of the comparison with the current text. */
  onRestoreHunk: (hunkId: string) => void;
  onRetry?: () => void;
  /** Goes back to the list. */
  onBack?: () => void;
}

function ViewSkeleton() {
  return (
    <div aria-busy className="flex flex-col gap-3">
      <Skeleton className="h-5 w-1/2" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-11/12" />
      <Skeleton className="h-4 w-3/4" />
      <span className="sr-only">{m.docs.versionLoading}</span>
    </div>
  );
}

function Hunk({
  hunk,
  compare,
  restorable,
  restoring,
  onRestore,
}: {
  hunk: DocVersionHunkView;
  compare: DocVersionCompareMode;
  restorable: boolean;
  restoring: boolean;
  onRestore: () => void;
}) {
  const lines = docVersionDiffLines(hunk);
  return (
    <li data-slot="doc-version-hunk" data-kind={hunk.kind} className="flex flex-col gap-1.5 rounded-md border border-border p-2">
      {compare === 'current' ? (
        <p className="text-xs text-muted-foreground">
          <span className="font-bold text-diff-removed">−</span> {DOC_VERSION_VERSION_SIDE} · <span className="font-bold text-diff-added">+</span> {DOC_VERSION_CURRENT_SIDE}
        </p>
      ) : null}
      <div className="flex flex-col gap-1">
        {lines.map((line, index) => (
          <div
            key={`${line.sign}-${String(index)}`}
            className={cn(
              'flex min-w-0 items-start gap-1.5 rounded-sm px-2 py-0.5 text-sm',
              line.tone === 'removed' ? 'bg-diff-removed-subtle text-diff-removed-foreground' : 'bg-diff-added-subtle text-diff-added-foreground',
            )}
          >
            <span aria-label={line.tone === 'removed' ? m.docs.versionBefore : m.docs.versionAfter} className={cn('font-bold', line.tone === 'removed' ? 'text-diff-removed' : 'text-diff-added')}>
              {line.sign}
            </span>
            <span className="min-w-0 break-words whitespace-pre-wrap">{line.markdown}</span>
          </div>
        ))}
      </div>
      {restorable || restoring ? (
        <Button variant="outline" size="xs" className="self-end" loading={restoring} disabled={restoring} onClick={onRestore}>
          {restoring ? DOC_VERSION_RESTORING_LABEL : DOC_VERSION_RESTORE_HUNK_LABEL}
        </Button>
      ) : null}
    </li>
  );
}

function DocVersionView({
  state,
  detail = null,
  now,
  compare,
  onCompareChange,
  restore,
  readOnly = false,
  onRestoreVersion,
  onRestoreHunk,
  onRetry,
  onBack,
}: DocVersionViewProps) {
  const [confirming, setConfirming] = useState(false);
  const back = onBack ? (
    <Button variant="ghost" size="sm" className="self-start" onClick={onBack}>
      <ArrowLeftIcon />
      {DOC_VERSION_BACK_LABEL}
    </Button>
  ) : null;
  if (state === 'loading' || (state === 'ready' && detail === null)) {
    return (
      <div className="flex flex-col gap-3">
        {back}
        <ViewSkeleton />
      </div>
    );
  }
  if (state === 'error' || detail === null) {
    return (
      <div className="flex flex-col gap-3">
        {back}
        <EmptyState
          kind="error"
          size="sm"
          title={DOC_VERSION_ERROR_TITLE}
          description={DOC_VERSIONS_ERROR_DESCRIPTION}
          action={
            onRetry ? (
              <Button variant="outline" size="sm" onClick={onRetry}>
                {DOC_VERSION_RETRY_LABEL}
              </Button>
            ) : null
          }
        />
      </div>
    );
  }
  const { version } = detail;
  const time = docVersionTime(version.createdAt, now);
  const restoringVersion = isRestoring(restore, { kind: 'version' });
  const showRestore = canRestoreVersion({ entry: version, readOnly, restore }) || restoringVersion;
  const noDifference = compare === 'previous' ? DOC_VERSION_NO_DIFFERENCE_PREVIOUS : DOC_VERSION_NO_DIFFERENCE_CURRENT;
  return (
    <div data-slot="doc-version-view" className="flex flex-col gap-4">
      {back}
      <header className="flex flex-col gap-1.5">
        <p className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
          <HistoryIcon aria-hidden className="size-4 text-muted-foreground" />
          {version.label}
        </p>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          {version.authors.map((author) => (
            <span key={author.id} className="inline-flex items-center gap-1">
              <ActorAvatar actor={author} size="xs" withTooltip={false} />
              {actorLabel(author)}
            </span>
          ))}
          <time dateTime={version.createdAt} title={time.absolute}>
            {time.absolute}
          </time>
        </p>
      </header>

      {restore.kind === 'refused' ? (
        <p role="alert" className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-sm text-foreground">
          <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
          {docVersionRefusalText(restore.reason)}
        </p>
      ) : null}

      {showRestore ? (
        <>
          <Button
            className="self-start"
            loading={restoringVersion}
            disabled={restoringVersion}
            onClick={() => {
              setConfirming(true);
            }}
          >
            {restoringVersion ? DOC_VERSION_RESTORING_LABEL : DOC_VERSION_RESTORE_LABEL}
          </Button>
          <ConfirmDialog
            open={confirming}
            onOpenChange={setConfirming}
            title={DOC_VERSION_RESTORE_CONFIRM_TITLE}
            description={DOC_VERSION_RESTORE_CONFIRM_DESCRIPTION}
            confirmLabel={DOC_VERSION_RESTORE_CONFIRM_LABEL}
            onConfirm={() => {
              setConfirming(false);
              onRestoreVersion();
            }}
          />
        </>
      ) : null}

      <Tabs
        value={compare}
        onValueChange={(value) => {
          if (value === 'previous' || value === 'current') onCompareChange(value);
        }}
      >
        <TabsList>
          <TabsTrigger value="previous">{DOC_VERSION_COMPARE_PREVIOUS_LABEL}</TabsTrigger>
          <TabsTrigger value="current">{DOC_VERSION_COMPARE_CURRENT_LABEL}</TabsTrigger>
        </TabsList>
      </Tabs>
      {detail.hunks.length === 0 ? (
        <p className="text-sm text-muted-foreground">{noDifference}</p>
      ) : (
        <ul aria-label={compare === 'previous' ? DOC_VERSION_COMPARE_PREVIOUS_LABEL : DOC_VERSION_COMPARE_CURRENT_LABEL} className="flex flex-col gap-2">
          {detail.hunks.map((hunk) => (
            <Hunk
              key={hunk.id}
              hunk={hunk}
              compare={compare}
              restorable={canRestoreHunk({ compare, hunk, readOnly, restore })}
              restoring={isRestoring(restore, { kind: 'hunk', hunkId: hunk.id })}
              onRestore={() => {
                onRestoreHunk(hunk.id);
              }}
            />
          ))}
        </ul>
      )}

      <section aria-label={DOC_VERSION_TEXT_HEADING} className="flex flex-col gap-2 border-t border-border pt-3">
        <h3 className="text-xs font-semibold text-muted-foreground">{DOC_VERSION_TEXT_HEADING}</h3>
        <MarkdownText variant="doc">{detail.contentMd}</MarkdownText>
      </section>
    </div>
  );
}

export { DocVersionView, type DocVersionViewProps };
