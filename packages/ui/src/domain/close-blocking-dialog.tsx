import { m } from '@physalis/i18n';
import { ConfirmDialog } from '#components/confirm-dialog';
import { RichMessage } from '#components/rich-message';

import { RefChip } from './ref-chip';

export interface ClosingTask {
  ref: string;
  title: string;
  blocking: number;
}

interface CloseBlockingDialogProps {
  /** The task about to be closed; null keeps the dialog closed. */
  task: ClosingTask | null;
  onCancel: () => void;
  onConfirm: () => void;
}

function CloseBlockingDialog({ task, onCancel, onConfirm }: CloseBlockingDialogProps) {
  return (
    <ConfirmDialog
      open={task !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      tone="default"
      title={task ? m.tasks.closeQuestion({ ref: task.ref }) : m.tasks.closeTaskQuestion}
      description={
        task ? (
          <RichMessage text={m.tasks.closeBlocking({ count: task.blocking })} marks={{ ref: () => <RefChip code={task.ref} /> }} />
        ) : null
      }
      confirmLabel={m.tasks.closeTask}
      cancelLabel={m.tasks.keepOpen}
      onConfirm={onConfirm}
    />
  );
}

export { CloseBlockingDialog, type CloseBlockingDialogProps };
