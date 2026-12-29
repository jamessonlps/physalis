import { cn } from 'cn';
import { CircleAlertIcon, TriangleAlertIcon } from 'lucide-react';
import type { ReactNode } from 'react';

interface StatusNoticeProps {
  tone: 'warning' | 'error';
  title: string;
  children: ReactNode;
}

function StatusNotice({ tone, title, children }: StatusNoticeProps) {
  const Icon = tone === 'error' ? CircleAlertIcon : TriangleAlertIcon;
  return (
    <div
      data-slot="status-notice"
      data-tone={tone}
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'flex gap-2.5 rounded-lg border p-3 text-sm text-foreground',
        tone === 'error' ? 'border-destructive/40 bg-destructive/8' : 'border-warning/60 bg-warning/12',
      )}
    >
      <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', tone === 'error' ? 'text-destructive' : 'text-warning')} />
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="font-bold">{title}</p>
        <p className="text-pretty">{children}</p>
      </div>
    </div>
  );
}

export { StatusNotice };
