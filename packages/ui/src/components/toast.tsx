import {
  CircleAlertIcon,
  CircleCheckIcon,
  InfoIcon,
  LoaderCircleIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { Toaster as Sonner, toast, type ToasterProps } from 'sonner';

import { useTheme } from '#components/theme-provider';

const TOAST_OFFSET_BOTTOM_VAR = '--toast-offset-bottom';

function Toaster(props: ToasterProps) {
  const { resolvedTheme } = useTheme();

  return (
    <Sonner
      theme={resolvedTheme}
      position="bottom-right"
      gap={8}
      offset={{ bottom: `var(${TOAST_OFFSET_BOTTOM_VAR}, 24px)` }}
      mobileOffset={{ bottom: `var(${TOAST_OFFSET_BOTTOM_VAR}, 16px)` }}
      style={{ zIndex: 'var(--z-toast)' }}
      icons={{
        success: <CircleCheckIcon className="size-4 text-success" />,
        info: <InfoIcon className="size-4 text-primary" />,
        warning: <TriangleAlertIcon className="size-4 text-warning" />,
        error: <CircleAlertIcon className="size-4 text-destructive" />,
        loading: <LoaderCircleIcon className="size-4 animate-spin text-muted-foreground" />,
      }}
      toastOptions={{
        unstyled: true,
        classNames: {
          toast:
            'group/toast flex w-(--width) items-start gap-2.5 rounded-lg border border-border bg-popover p-3 text-sm text-popover-foreground shadow-lg',
          icon: 'mt-0.5 flex size-4 shrink-0 items-center justify-center',
          content: 'flex min-w-0 flex-1 flex-col gap-0.5',
          title: 'font-semibold',
          description: 'text-xs text-muted-foreground',
          actionButton:
            'ml-2 inline-flex h-7 shrink-0 cursor-pointer items-center rounded-md bg-primary px-2.5 text-xs font-semibold text-primary-foreground hover:bg-primary/90',
          cancelButton:
            'ml-2 inline-flex h-7 shrink-0 cursor-pointer items-center rounded-md px-2.5 text-xs font-semibold text-muted-foreground hover:bg-accent',
          closeButton: 'border-border bg-popover text-muted-foreground',
        },
      }}
      {...props}
    />
  );
}

export { TOAST_OFFSET_BOTTOM_VAR, Toaster, toast };
