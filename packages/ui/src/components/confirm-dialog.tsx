import { m } from '@physalis/i18n';
import type { ReactNode } from 'react';

import { Button } from '#components/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#components/dialog';

interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Direct question, such as "Revoke the Codex connection?". */
  title: string;
  /** What happens on confirm and what stays as it is. */
  description: ReactNode;
  /** The action verb, repeated from the button that opened it: "Revoke connection". */
  confirmLabel: string;
  /** Keep as it is: "Keep connection", "Cancel". */
  cancelLabel?: string;
  /** destructive for ending, deleting and undoing; default for the rest. */
  tone?: 'destructive' | 'default';
  /** Confirmation in progress: the button shows a loading state. */
  pending?: boolean;
  onConfirm: () => void;
}

function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel = m.common.cancel,
  tone = 'destructive',
  pending = false,
  onConfirm,
}: ConfirmDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent role="alertdialog">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">{cancelLabel}</Button>
          </DialogClose>
          <Button variant={tone} loading={pending} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export { ConfirmDialog, type ConfirmDialogProps };
