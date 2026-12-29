import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { CircleHelpIcon, CopyIcon } from 'lucide-react';
import { useId, useRef, useState, type ReactNode } from 'react';

import { Button } from '#components/button';
import { AppLink, type AppLinkProps } from '#components/link';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '#components/sheet';
import { focusRing } from '#lib/styles';

interface HelpSheetProps {
  /** Panel title: the topic, as in "Connections". */
  title: string;
  /** One sentence that sums up what the page is for. */
  summary: ReactNode;
  /** Text of the header button. */
  label?: string;
  /** Opens the panel from outside (for example, from the empty state of the page). Without this, the panel manages itself. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The panel sections: HelpSection, HelpSteps, HelpList and HelpCommand. */
  children: ReactNode;
}

function HelpSheet({ title, summary, label = m.common.howItWorks, open, onOpenChange, children }: HelpSheetProps) {
  const [ownOpen, setOwnOpen] = useState(false);
  const shown = open ?? ownOpen;
  const contentRef = useRef<HTMLDivElement>(null);
  return (
    <Sheet
      open={shown}
      onOpenChange={(next) => {
        setOwnOpen(next);
        onOpenChange?.(next);
      }}
    >
      <SheetTrigger asChild>
        <Button variant="ghost">
          <CircleHelpIcon />
          {label}
        </Button>
      </SheetTrigger>
      <SheetContent
        ref={contentRef}
        data-slot="help-sheet"
        className="gap-0 overflow-y-auto sm:max-w-md"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          contentRef.current?.focus();
        }}
      >
        <SheetHeader className="border-b border-border">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{summary}</SheetDescription>
        </SheetHeader>
        <div className="flex min-w-0 flex-col gap-6 p-4">{children}</div>
      </SheetContent>
    </Sheet>
  );
}

function useHelpOpen(controlled?: boolean, onChange?: (open: boolean) => void): [boolean, (open: boolean) => void] {
  const [own, setOwn] = useState(false);
  return [
    controlled ?? own,
    (next) => {
      setOwn(next);
      onChange?.(next);
    },
  ];
}

function HelpSection({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  const id = useId();
  return (
    <section data-slot="help-section" aria-labelledby={id} className={cn('flex min-w-0 flex-col gap-2', className)}>
      <h3 id={id} className="text-base font-bold text-foreground">
        {title}
      </h3>
      <div className="flex min-w-0 flex-col gap-2 text-sm text-pretty text-foreground">{children}</div>
    </section>
  );
}

function HelpSteps({ children }: { children: ReactNode }) {
  return (
    <ol data-slot="help-steps" className="flex list-decimal flex-col gap-3 pl-5 text-sm marker:font-bold marker:text-muted-foreground">
      {children}
    </ol>
  );
}

function HelpStep({ children }: { children: ReactNode }) {
  return (
    <li className="pl-1 text-pretty text-foreground">
      <div className="flex min-w-0 flex-col gap-2">{children}</div>
    </li>
  );
}

function HelpList({ children }: { children: ReactNode }) {
  return <ul data-slot="help-list" className="flex list-disc flex-col gap-1.5 pl-5 text-sm marker:text-muted-foreground">{children}</ul>;
}

function HelpItem({ children }: { children: ReactNode }) {
  return <li className="pl-1 text-pretty text-foreground">{children}</li>;
}

function HelpLink({ to, children }: Pick<AppLinkProps, 'to' | 'children'>) {
  return (
    <AppLink to={to} className={cn('rounded-xs font-semibold text-primary underline underline-offset-4 hover:text-primary/80', focusRing)}>
      {children}
    </AppLink>
  );
}

function HelpCode({ children }: { children: ReactNode }) {
  return <code className="rounded-xs bg-code-background px-1 py-0.5 font-mono text-xs wrap-anywhere text-code-foreground">{children}</code>;
}

function HelpCommand({ command, onCopy, label = m.common.copy }: { command: string; onCopy: (text: string) => void; label?: string }) {
  return (
    <div data-slot="help-command" className="flex min-w-0 flex-col gap-1.5 rounded-md bg-code-background p-2">
      <pre className="font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere text-code-foreground">{command}</pre>
      <div className="flex justify-end">
        <Button
          variant="outline"
          size="xs"
          onClick={() => {
            onCopy(command);
          }}
        >
          <CopyIcon />
          {label}
        </Button>
      </div>
    </div>
  );
}

export { HelpSheet, HelpSection, HelpSteps, HelpStep, HelpList, HelpItem, HelpLink, HelpCode, HelpCommand, useHelpOpen, type HelpSheetProps };
