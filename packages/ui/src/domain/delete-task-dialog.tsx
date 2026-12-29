import { ConfirmDialog } from '#components/confirm-dialog';
import { DELETE_TASK_CONFIRM_LABEL, DELETE_TASK_TITLE, deleteTaskDescription } from '#lib/trash';

interface DeletingTask {
  id: string;
  ref: string;
  subtaskCount: number;
}

interface DeleteTaskDialogProps {
  /** The task to delete; null keeps the dialog closed. */
  task: DeletingTask | null;
  onOpenChange: (open: boolean) => void;
  /** Moves the task (and its subtasks) to the "Trash"; the caller closes the dialog. */
  onConfirm: (taskId: string) => void;
}

function DeleteTaskDialog({ task, onOpenChange, onConfirm }: DeleteTaskDialogProps) {
  return (
    <ConfirmDialog
      open={task !== null}
      onOpenChange={onOpenChange}
      title={DELETE_TASK_TITLE}
      description={deleteTaskDescription(task?.subtaskCount ?? 0)}
      confirmLabel={DELETE_TASK_CONFIRM_LABEL}
      onConfirm={() => {
        if (task) onConfirm(task.id);
      }}
    />
  );
}

export { DeleteTaskDialog, type DeleteTaskDialogProps, type DeletingTask };
