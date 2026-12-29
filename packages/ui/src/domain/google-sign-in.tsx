import { m } from '@physalis/i18n';
import { useId } from 'react';

import { Button } from '#components/button';

function GoogleGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className="size-4 fill-current">
      <path d="M21.6 12.23c0-.68-.06-1.36-.18-2.02H12v3.82h5.39a4.6 4.6 0 0 1-2 3.02v2.5h3.23c1.9-1.75 2.98-4.32 2.98-7.32Z" />
      <path d="M12 22c2.7 0 4.96-.9 6.62-2.43l-3.23-2.5c-.9.6-2.04.95-3.39.95-2.6 0-4.81-1.76-5.6-4.12H3.07v2.58A10 10 0 0 0 12 22Z" />
      <path d="M6.4 13.9A6 6 0 0 1 6.08 12c0-.66.11-1.3.32-1.9V7.52H3.07a10 10 0 0 0 0 8.96L6.4 13.9Z" />
      <path d="M12 5.98c1.47 0 2.79.5 3.82 1.5l2.87-2.87A9.6 9.6 0 0 0 12 2a10 10 0 0 0-8.93 5.52L6.4 10.1C7.19 7.74 9.4 5.98 12 5.98Z" />
    </svg>
  );
}

export interface GoogleSignInOptions {
  /** Without this function, the button shows disabled, with the notice that it is coming soon. */
  onContinue?: () => void;
  /** Redirecting to Google. */
  pending?: boolean;
}

function GoogleSignIn({ onContinue, pending = false }: GoogleSignInOptions) {
  const available = onContinue !== undefined;
  const hintId = useId();
  return (
    <div data-slot="google-sign-in" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="lg"
          className="w-full"
          disabled={!available}
          loading={pending}
          aria-describedby={available ? undefined : hintId}
          onClick={onContinue}
        >
          {pending ? null : <GoogleGlyph />}
          {m.auth.continueWithGoogle}
        </Button>
        {available ? null : (
          <p id={hintId} className="text-center text-xs text-muted-foreground">
            {m.auth.googleSoon}
          </p>
        )}
      </div>
      <div className="flex items-center gap-3 text-xs text-muted-foreground" role="separator" aria-label={m.auth.orWithEmail}>
        <span aria-hidden className="h-px flex-1 bg-border" />
        <span aria-hidden>{m.auth.orWithEmail}</span>
        <span aria-hidden className="h-px flex-1 bg-border" />
      </div>
    </div>
  );
}

export { GoogleSignIn };
