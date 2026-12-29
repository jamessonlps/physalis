import { cn } from 'cn';
import type { ReactNode } from 'react';

import { BrandMark } from '#domain/brand';

interface AuthLayoutProps {
  /** Card title (h1), such as "Sign in to Physalis". */
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  /** Below the card: a link to the other sign-in screen. */
  footer?: ReactNode;
  /** md for forms with more fields, such as "First-time setup". */
  width?: 'sm' | 'md';
}

function AuthLayout({ title, description, children, footer, width = 'sm' }: AuthLayoutProps) {
  return (
    <div
      data-slot="auth-layout"
      className="flex min-h-dvh flex-col items-center bg-background px-4 py-10 text-foreground sm:justify-center sm:py-16"
    >
      <main className={cn('flex w-full flex-col gap-6', width === 'sm' ? 'max-w-sm' : 'max-w-md')}>
        <div className="flex flex-col gap-4">
          <span className="flex items-center gap-2.5">
            <BrandMark className="size-8" />
            <span className="text-xl font-extrabold tracking-tight">Physalis</span>
          </span>
          <div className="flex flex-col gap-1">
            <h1 className="text-2xl font-bold tracking-tight text-balance sm:text-3xl">{title}</h1>
            {description ? <p className="text-base text-pretty text-muted-foreground">{description}</p> : null}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-card p-5 text-card-foreground shadow-sm sm:p-6">{children}</div>
        {footer ? <div className="text-center text-sm text-muted-foreground">{footer}</div> : null}
      </main>
    </div>
  );
}

export { AuthLayout, type AuthLayoutProps };
