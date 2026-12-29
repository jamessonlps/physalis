import { m } from '@physalis/i18n';
import { Button } from '#components/button';
import { AppLink } from '#components/link';
import { Skeleton } from '#components/skeleton';
import { EmptyState } from '#domain/empty-state';
import { MovePanel } from '#domain/move-dialog';
import type { MoveDestination, MoveRequest, MoveSubject, ScreenState, SpaceNode } from '#lib/domain';
import { Page } from '#patterns/page';
import { PageHeader } from '#patterns/page-header';

export interface MoveTaskScreenProps {
  state: ScreenState | 'not-found';
  /** The task (or tasks) being moved, with its subtasks. */
  subjects: MoveSubject[];
  /** Ref requested in the URL, for the error messages. */
  requestedRef?: string;
  spaces: SpaceNode[];
  /** Status of each list that can be the destination. */
  destinations: MoveDestination[];
  /** List where the task is now. */
  currentListId: string;
  /** Move in progress. */
  pending?: boolean;
  /** Why the last move did not happen. */
  error?: string | null;
  /** Destination list chosen on mount (for stories). */
  defaultListId?: string;
  onMove: (request: MoveRequest) => void;
  /** Goes back to where the person was. */
  onCancel: () => void;
  onRetry?: () => void;
}

export function MoveTaskScreen({
  state,
  subjects,
  requestedRef,
  spaces,
  destinations,
  currentListId,
  pending = false,
  error = null,
  defaultListId,
  onMove,
  onCancel,
  onRetry,
}: MoveTaskScreenProps) {
  const first = subjects[0];
  const title = first ? m.organize.moveRef({ ref: first.ref }) : requestedRef ? m.organize.moveRef({ ref: requestedRef }) : m.organize.moveTask;
  return (
    <Page
      width="content"
      busy={state === 'loading'}
      header={
        <PageHeader
          title={title}
          description={first ? first.title : undefined}
          breadcrumb={[{ label: m.organize.task, ...(first ? { to: { kind: 'task', ref: first.ref } } : {}) }]}
        />
      }
    >
      {state === 'loading' ? (
        <div className="flex flex-col gap-4" aria-busy>
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-2/3" />
          <span className="sr-only">{m.organize.loadingTask}</span>
        </div>
      ) : null}

      {state === 'error' ? (
        <EmptyState
          kind="error"
          title={m.organize.taskFailed}
          description={m.organize.moveLoadFailedDescription}
          action={
            onRetry ? (
              <Button variant="outline" onClick={onRetry}>
                {m.common.tryAgain}
              </Button>
            ) : null
          }
        />
      ) : null}

      {state === 'not-found' ? (
        <EmptyState
          kind="no-results"
          title={requestedRef ? m.organize.refDoesNotExist({ ref: requestedRef }) : m.organize.taskNotFound}
          description={m.organize.maybeArchived}
          action={
            <Button asChild variant="outline">
              <AppLink to={{ kind: 'archived' }}>{m.organize.seeArchived}</AppLink>
            </Button>
          }
        />
      ) : null}

      {state === 'ready' && subjects.length > 0 ? (
        <div>
          <MovePanel
            subjects={subjects}
            spaces={spaces}
            destinations={destinations}
            currentListId={currentListId}
            pending={pending}
            error={error}
            {...(defaultListId ? { defaultListId } : {})}
            onMove={onMove}
            onCancel={onCancel}
          />
        </div>
      ) : null}
    </Page>
  );
}
