import { useNavigate } from '@tanstack/react-router';
import { useCallback } from 'react';

function withoutTask<T extends { task?: string }>(search: T): Omit<T, 'task'> {
  const next = { ...search };
  delete next.task;
  return next;
}

export function useTaskNavigation() {
  const navigate = useNavigate();

  const openTask = useCallback(
    (ref: string) => {
      void navigate({ to: '.', search: (prev) => ({ ...prev, task: ref }) });
    },
    [navigate],
  );

  const closeTask = useCallback(() => {
    void navigate({ to: '.', search: (prev) => withoutTask(prev) });
  }, [navigate]);

  return { openTask, closeTask };
}
