import type { ReactNode } from 'react';

import { Brand } from '#domain/brand';

interface StandalonePageProps {
  children: ReactNode;
}

function StandalonePage({ children }: StandalonePageProps) {
  return (
    <div data-slot="standalone-page" className="flex min-h-dvh flex-col bg-background text-foreground">
      <header className="flex h-12 shrink-0 items-center border-b border-border px-4 sm:px-6">
        <Brand />
      </header>
      <main id="content" className="flex flex-1 flex-col items-center justify-center px-4 py-10">
        <div className="w-full max-w-lg">{children}</div>
      </main>
    </div>
  );
}

export { StandalonePage, type StandalonePageProps };
