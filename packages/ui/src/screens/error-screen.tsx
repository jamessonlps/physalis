import { m } from '@physalis/i18n';

import { Button } from '#components/button';
import { AppLink } from '#components/link';
import { RichMessage } from '#components/rich-message';
import { EmptyState } from '#domain/empty-state';
import { StandalonePage } from '#patterns/standalone-page';

export interface ErrorScreenProps {
  /** Tries to mount the screen again. */
  onRetry: () => void;
  /** Technical error message, hidden under "Technical details". */
  details?: string | null;
  /** Trace id, to find the error in the logs. */
  traceId?: string | null;
}

export function ErrorScreen({ onRetry, details = null, traceId = null }: ErrorScreenProps) {
  return (
    <StandalonePage>
      <EmptyState
        kind="error"
        title={m.shell.errorTitle}
        description={m.shell.errorDescription}
        action={
          <>
            <Button onClick={onRetry}>{m.common.tryAgain}</Button>
            <Button asChild variant="outline">
              <AppLink to={{ kind: 'my-work' }}>{m.common.goToMyWork}</AppLink>
            </Button>
          </>
        }
      />
      {details || traceId ? (
        <details className="group/details mx-auto max-w-md rounded-lg border border-border bg-card text-sm">
          <summary className="cursor-pointer list-none rounded-lg px-3 py-2 font-semibold text-muted-foreground outline-none select-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/40">
            {m.shell.technicalDetails}
          </summary>
          <div className="flex flex-col gap-2 border-t border-border px-3 py-2">
            {details ? (
              <pre className="overflow-x-auto rounded-md bg-code-background px-2 py-1.5 font-mono text-xs whitespace-pre-wrap break-words text-code-foreground">
                {details}
              </pre>
            ) : null}
            {traceId ? (
              <p className="text-xs text-muted-foreground">
                <RichMessage text={m.shell.traceLine} marks={{ id: () => <span className="font-mono text-foreground">{traceId}</span> }} />
              </p>
            ) : null}
          </div>
        </details>
      ) : null}
    </StandalonePage>
  );
}
