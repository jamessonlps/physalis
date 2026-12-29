import { cn } from 'cn';
import { InfoIcon } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';

function Toolbar({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="toolbar" className={cn('flex flex-wrap items-center gap-2', className)} {...props} />;
}

function ToolbarSpacer() {
  return <span aria-hidden data-slot="toolbar-spacer" className="flex-1" />;
}

function ToolbarNote({ children }: { children: ReactNode }) {
  return (
    <p data-slot="toolbar-note" className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <InfoIcon aria-hidden className="size-3.5 shrink-0" />
      {children}
    </p>
  );
}

export { Toolbar, ToolbarNote, ToolbarSpacer };
