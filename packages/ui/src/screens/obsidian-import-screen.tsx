import { m } from '@physalis/i18n';
import { CircleAlertIcon, FileTextIcon, Link2OffIcon, RotateCcwIcon, SquareCheckBigIcon } from 'lucide-react';

import { Button } from '#components/button';
import { AppLink } from '#components/link';
import { RichMessage } from '#components/rich-message';
import { Progress } from '#components/progress';
import { Skeleton } from '#components/skeleton';
import { ActorAvatar } from '#domain/actor-avatar';
import { EmptyState } from '#domain/empty-state';
import { SourceBadge } from '#domain/source-badge';
import type { ImportedNote, ObsidianImport, ScreenState } from '#lib/domain';
import { formatDateTime, formatInteger } from '#lib/format';
import { failedNotes, importProgress } from '#lib/workspace';
import { Callout } from '#patterns/callout';
import { Page } from '#patterns/page';
import { PageHeader } from '#patterns/page-header';
import { Section } from '#patterns/section';

export interface ObsidianImportScreenProps {
  state: ScreenState;
  /** The most recent import; null when there has never been one. */
  job: ObsidianImport | null;
  /** Retries importing a note that failed. */
  onRetryNote?: (id: string) => void;
  /** Retries importing all the ones that failed. */
  onRetryFailed?: () => void;
  onRetry?: () => void;
}

function sourceOf(job: ObsidianImport, note: ImportedNote) {
  return { system: 'obsidian' as const, vault: job.vault, path: note.vaultPath, importedAt: job.finishedAt ?? job.startedAt };
}

function NoteTitle({ note }: { note: ImportedNote }) {
  const Icon = note.kind === 'task' ? SquareCheckBigIcon : FileTextIcon;
  const label = (
    <>
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate text-base font-semibold">{note.title}</span>
    </>
  );
  if (note.status === 'imported' && note.targetId !== null) {
    return (
      <AppLink
        to={note.kind === 'task' ? { kind: 'task', ref: note.targetId } : { kind: 'doc', docId: note.targetId }}
        className="flex min-w-0 items-center gap-2 rounded-xs hover:underline hover:decoration-border hover:underline-offset-4"
      >
        {label}
      </AppLink>
    );
  }
  return <span className="flex min-w-0 items-center gap-2">{label}</span>;
}

function NoteRow({ job, note, onRetry }: { job: ObsidianImport; note: ImportedNote; onRetry?: (() => void) | undefined }) {
  const failed = note.status === 'failed';
  return (
    <li data-slot="import-note" data-status={note.status} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border py-2.5 pl-1">
      <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1">
        <NoteTitle note={note} />
        <SourceBadge source={sourceOf(job, note)} variant="path" />
        {failed ? (
          <p role="alert" className="flex items-start gap-1.5 text-xs text-destructive">
            <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span>{m.imports.failedNote({ error: note.error ?? '' })}</span>
          </p>
        ) : (
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span>{m.imports.noteLocation({ kind: note.kind, location: note.location ?? '' })}</span>
            {note.tags.length > 0 ? <span>{m.imports.tagList({ tags: note.tags.map((tag) => `#${tag}`).join(' ') })}</span> : null}
          </p>
        )}
      </div>
      {!failed && note.unresolvedLinks > 0 ? (
        <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
          <Link2OffIcon aria-hidden className="size-3.5" />
          {m.imports.unresolvedLinksCount({ count: note.unresolvedLinks })}
        </span>
      ) : null}
      {failed && onRetry ? (
        <Button variant="outline" size="xs" onClick={onRetry}>
          <RotateCcwIcon />
          {m.common.tryAgain}
        </Button>
      ) : null}
    </li>
  );
}

function ProgressCard({ job }: { job: ObsidianImport }) {
  const progress = importProgress(job);
  const links = job.unresolvedLinks.length;
  return (
    <section
      aria-label={m.imports.progressAria}
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 text-card-foreground"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <ActorAvatar actor={job.agent} size="xs" showName />
        <span className="text-muted-foreground">
          <RichMessage
            text={m.imports.agentImporting}
            marks={{
              vault: () => <span className="font-semibold text-foreground">{job.vault}</span>,
              session: () => <span className="font-semibold text-foreground">{job.session}</span>,
            }}
          />
        </span>
      </div>
      <Progress
        value={progress.done}
        max={progress.total}
        tone={progress.running ? 'agent' : progress.failed > 0 ? 'warning' : 'default'}
        aria-label={m.imports.processedAria({ done: formatInteger(progress.done), total: formatInteger(progress.total) })}
      />
      <p className="flex flex-wrap items-baseline gap-x-6 gap-y-1 text-sm text-muted-foreground">
        <span className="font-semibold text-foreground tabular-nums">
          {progress.running
            ? m.imports.importing({ done: formatInteger(progress.done), total: formatInteger(progress.total) })
            : m.imports.finishedOn({ when: formatDateTime(job.finishedAt ?? job.startedAt) })}
        </span>
        <span className="tabular-nums">{m.imports.importedCount({ count: progress.imported })}</span>
        <span className="tabular-nums">{m.imports.failedCount({ count: progress.failed })}</span>
        <span className="tabular-nums">{m.imports.unresolvedLinksCount({ count: links })}</span>
      </p>
    </section>
  );
}

export function ObsidianImportScreen({ state, job, onRetryNote, onRetryFailed, onRetry }: ObsidianImportScreenProps) {
  const failed = job ? failedNotes(job) : [];
  const imported = job ? job.notes.filter((note) => note.status === 'imported') : [];
  const progress = job ? importProgress(job) : null;
  return (
    <Page
      width="content"
      busy={state === 'loading'}
      header={
        <PageHeader
          title={m.imports.title}
          meta={job && progress ? m.imports.notesInVault({ count: progress.total }) : undefined}
          description={m.imports.description}
        />
      }
    >
      {state === 'loading' ? (
        <div className="flex flex-col gap-4" aria-busy>
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-5 w-40" />
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} className="flex flex-col gap-1.5 border-b border-border pb-3">
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="h-3.5 w-2/3" />
            </div>
          ))}
          <span className="sr-only">{m.imports.loading}</span>
        </div>
      ) : null}

      {state === 'error' ? (
        <EmptyState
          kind="error"
          title={m.imports.errorTitle}
          description={m.imports.errorDescription}
          action={
            onRetry ? (
              <Button variant="outline" onClick={onRetry}>
                {m.common.tryAgain}
              </Button>
            ) : null
          }
        />
      ) : null}

      {state === 'ready' && job === null ? (
        <EmptyState
          kind="empty"
          title={m.imports.emptyTitle}
          description={m.imports.emptyDescription}
          action={
            <Button asChild variant="outline">
              <AppLink to={{ kind: 'settings', section: 'connections' }}>{m.imports.createConnection}</AppLink>
            </Button>
          }
        />
      ) : null}

      {state === 'ready' && job ? (
        <>
          <ProgressCard job={job} />

          {failed.length > 0 ? (
            <Callout
              tone="error"
              title={m.imports.notesNotImported({ count: failed.length })}
              actions={
                onRetryFailed ? (
                  <Button size="sm" variant="outline" onClick={onRetryFailed}>
                    <RotateCcwIcon />
                    {m.imports.retryAll}
                  </Button>
                ) : null
              }
            >
              {m.imports.notesNotImportedBody}
            </Callout>
          ) : null}

          {failed.length > 0 ? (
            <Section title={m.imports.failuresSection} count={failed.length} tone="danger">
              <ul className="border-t border-border">
                {failed.map((note) => (
                  <NoteRow
                    key={note.id}
                    job={job}
                    note={note}
                    onRetry={
                      onRetryNote
                        ? () => {
                            onRetryNote(note.id);
                          }
                        : undefined
                    }
                  />
                ))}
              </ul>
            </Section>
          ) : null}

          <Section title={m.imports.importedSection} count={imported.length} hint={m.imports.importedHint}>
            {imported.length === 0 ? (
              <p className="text-sm text-muted-foreground">{m.imports.noneImportedYet}</p>
            ) : (
              <ul className="border-t border-border">
                {imported.map((note) => (
                  <NoteRow key={note.id} job={job} note={note} />
                ))}
              </ul>
            )}
          </Section>

          {job.unresolvedLinks.length > 0 ? (
            <Section title={m.imports.unresolvedSection} count={job.unresolvedLinks.length} hint={m.imports.unresolvedHint}>
              <ul className="border-t border-border">
                {job.unresolvedLinks.map((link) => (
                  <li key={link.id} data-slot="unresolved-link" className="flex flex-col gap-0.5 border-b border-border py-2.5 pl-1">
                    <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
                      <code className="rounded-xs bg-code-background px-1 py-0.5 font-mono text-code-foreground">[[{link.target}]]</code>
                      <span className="text-muted-foreground">
                        <RichMessage
                          text={m.imports.linkFrom}
                          marks={{ title: () => <span className="font-semibold text-foreground">{link.fromTitle}</span> }}
                        />
                      </span>
                    </p>
                    <SourceBadge source={{ system: 'obsidian', vault: job.vault, path: link.fromPath, importedAt: job.startedAt }} variant="path" />
                    {link.suggestion ? (
                      <p className="text-xs text-muted-foreground">
                        <RichMessage
                          text={m.imports.similarTo}
                          marks={{ item: () => <span className="font-semibold text-foreground">{link.suggestion}</span> }}
                        />
                      </p>
                    ) : (
                      <p className="text-xs text-muted-foreground">{m.imports.noSimilar}</p>
                    )}
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
        </>
      ) : null}
    </Page>
  );
}
