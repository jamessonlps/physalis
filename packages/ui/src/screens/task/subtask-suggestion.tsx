import { m } from '@physalis/i18n';
import { useState } from 'react';

import { Checkbox } from '#components/checkbox';
import { AiSuggestion } from '#domain/ai-suggestion';
import type { AiRun } from '#lib/domain';

export function SubtaskSuggestion({
  run,
  onCreate,
  onRegenerate,
  onDiscard,
}: {
  run: AiRun<string[]>;
  onCreate: (titles: string[]) => void;
  onRegenerate: () => void;
  onDiscard: () => void;
}) {
  const [skipped, setSkipped] = useState<ReadonlySet<number>>(new Set());
  if (run.status === 'idle') return null;
  const titles = run.status === 'ready' ? run.result : [];
  const chosen = titles.filter((_, index) => !skipped.has(index));
  return (
    <AiSuggestion
      state={run.status}
      className="mb-3"
      generatingLabel={m.tasks.thinkingSubtasks}
      readyLabel={m.tasks.suggestedSubtasks({ count: titles.length })}
      {...(run.status === 'ready' ? { basis: run.basis } : {})}
      {...(run.status === 'error' ? { error: run.message } : {})}
      acceptLabel={chosen.length === 0 ? m.tasks.createSubtasks : m.tasks.createSubtaskCount({ count: chosen.length })}
      acceptDisabled={chosen.length === 0}
      onAccept={() => {
        onCreate(chosen);
      }}
      onRegenerate={onRegenerate}
      onRetry={onRegenerate}
      onDiscard={onDiscard}
    >
      <ul className="flex flex-col gap-1">
        {titles.map((title, index) => (
          <li key={title}>
            <label className="flex min-h-7 cursor-pointer items-center gap-2 text-base">
              <Checkbox
                checked={!skipped.has(index)}
                onCheckedChange={(checked) => {
                  setSkipped((current) => {
                    const next = new Set(current);
                    if (checked === true) next.delete(index);
                    else next.add(index);
                    return next;
                  });
                }}
              />
              {title}
            </label>
          </li>
        ))}
      </ul>
    </AiSuggestion>
  );
}
