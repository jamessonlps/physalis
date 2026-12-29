import { m } from '@physalis/i18n';

import { Button } from '#components/button';
import { AppLink } from '#components/link';
import { Skeleton } from '#components/skeleton';
import { Brand } from '#domain/brand';
import { EmptyState } from '#domain/empty-state';
import { TaskRowSkeleton } from '#domain/task-row';
import { StandalonePage } from '#patterns/standalone-page';

export type AppStateKind = 'initial-loading' | 'server-unavailable' | 'session-expired';

export interface AppStateScreenProps {
  kind: AppStateKind;
  /** Server unavailable: retry now. */
  onRetry?: () => void;
  /** Server unavailable: seconds until the next automatic attempt. */
  nextRetryInSeconds?: number | null;
}

function InitialLoading() {
  return (
    <div className="flex h-dvh overflow-hidden bg-background text-foreground" aria-busy>
      <aside aria-hidden className="hidden w-sidebar shrink-0 flex-col gap-5 border-r border-border bg-sidebar px-4 lg:flex">
        <div className="flex h-12 items-center">
          <Brand />
        </div>
        <div className="flex flex-col gap-2.5">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
        </div>
        <div className="flex flex-col gap-2.5">
          <Skeleton className="h-3 w-16" />
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} className={index % 3 === 0 ? 'h-4 w-3/4' : 'ml-5 h-4 w-1/2'} />
          ))}
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header aria-hidden className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-4">
          <span className="lg:hidden">
            <Brand />
          </span>
          <Skeleton className="hidden h-8 w-full max-w-md sm:block" />
        </header>
        <main className="flex flex-col gap-6 px-4 pt-5 sm:px-6">
          <div aria-hidden className="flex flex-col gap-2">
            <Skeleton className="h-8 w-56" />
            <Skeleton className="h-4 w-72 max-w-full" />
          </div>
          <div aria-hidden className="border-t border-border">
            {Array.from({ length: 7 }, (_, index) => (
              <TaskRowSkeleton key={index} />
            ))}
          </div>
          <p className="sr-only" role="status">
            {m.shell.openingApp}
          </p>
        </main>
      </div>
    </div>
  );
}

export function AppStateScreen({ kind, onRetry, nextRetryInSeconds = null }: AppStateScreenProps) {
  if (kind === 'initial-loading') return <InitialLoading />;

  if (kind === 'server-unavailable') {
    return (
      <StandalonePage>
        <EmptyState
          kind="degraded"
          title={m.shell.serverDownTitle}
          description={
            <>
              {m.shell.serverDownDescription}
              {nextRetryInSeconds !== null ? (
                <span className="mt-1 block tabular-nums" aria-live="polite">
                  {m.shell.serverDownRetry({ seconds: nextRetryInSeconds })}
                </span>
              ) : null}
            </>
          }
          action={onRetry ? <Button onClick={onRetry}>{m.common.tryAgain}</Button> : null}
        />
      </StandalonePage>
    );
  }

  return (
    <StandalonePage>
      <EmptyState
        kind="forbidden"
        title={m.shell.sessionExpiredTitle}
        description={m.shell.sessionExpiredDescription}
        action={
          <Button asChild>
            <AppLink to={{ kind: 'sign-in' }}>{m.shell.signInAgain}</AppLink>
          </Button>
        }
      />
    </StandalonePage>
  );
}
