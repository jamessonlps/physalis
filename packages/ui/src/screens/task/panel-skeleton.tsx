import { m } from '@physalis/i18n';
import { Skeleton } from '#components/skeleton';

export function PanelSkeleton() {
  return (
    <div className="flex flex-col gap-6 px-6 py-5" aria-busy>
      <Skeleton className="h-7 w-3/4" />
      <div className="grid gap-3 @lg:grid-cols-2">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="flex items-center gap-3">
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-4 w-28" />
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-11/12" />
        <Skeleton className="h-4 w-2/3" />
      </div>
      <span className="sr-only">{m.tasks.loadingTask}</span>
    </div>
  );
}
