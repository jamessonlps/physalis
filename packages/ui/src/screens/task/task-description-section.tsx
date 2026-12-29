import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { SparklesIcon } from 'lucide-react';

import { Button } from '#components/button';
import { AiSuggestion } from '#domain/ai-suggestion';
import { MarkdownText } from '#domain/markdown';
import type { MentionSearch } from '#domain/mention-textarea';
import type { TaskAi, TaskDetail, TaskPatch } from '#lib/domain';

import { Description } from './description';
import { SectionHeading } from './shared';

export interface TaskDescriptionSectionProps {
  task: TaskDetail;
  ai?: TaskAi | undefined;
  onChange?: ((patch: TaskPatch, baseRevision: number) => void) | undefined;
  mentions?: MentionSearch | undefined;
  refTitles?: Readonly<Record<string, string>> | undefined;
  onOpenRef?: ((ref: string) => void) | undefined;
  defaultEditing?: boolean;
}

export function TaskDescriptionSection({ task, ai, onChange, mentions, refTitles, onOpenRef, defaultEditing }: TaskDescriptionSectionProps) {
  return (
    <section aria-labelledby="panel-description">
      <SectionHeading
        aside={
          ai && onChange ? (
            <Button
              variant="outline"
              size="xs"
              className={cn('ml-auto', task.descriptionMd.trim() !== '' && 'mr-20')}
              disabled={ai.description.status === 'generating'}
              onClick={() => {
                ai.onGenerate('description');
              }}
            >
              <SparklesIcon />
              {task.descriptionMd.trim() === '' ? m.tasks.writeWithAi : m.tasks.rewriteWithAi}
            </Button>
          ) : null
        }
      >
        <span id="panel-description">{m.tasks.description}</span>
      </SectionHeading>
      {ai && ai.description.status !== 'idle' ? (
        <AiSuggestion
          state={ai.description.status}
          className="mb-3"
          generatingLabel={m.tasks.writingDescription}
          readyLabel={m.tasks.suggestedDescription}
          {...(ai.description.status === 'ready' ? { basis: ai.description.basis } : {})}
          {...(ai.description.status === 'error' ? { error: ai.description.message } : {})}
          acceptLabel={m.tasks.useDescription}
          {...(task.descriptionMd.trim() === '' ? {} : { acceptNote: m.tasks.replacesDescription })}
          onAccept={() => {
            if (ai.description.status !== 'ready') return;
            onChange?.({ descriptionMd: ai.description.result }, task.revision);
            ai.onDiscard('description');
          }}
          onRegenerate={() => {
            ai.onGenerate('description');
          }}
          onRetry={() => {
            ai.onGenerate('description');
          }}
          onDiscard={() => {
            ai.onDiscard('description');
          }}
        >
          {ai.description.status === 'ready' ? <MarkdownText>{ai.description.result}</MarkdownText> : null}
        </AiSuggestion>
      ) : null}
      {ai && ai.description.status !== 'idle' && task.descriptionMd.trim() === '' ? null : (
      <Description
        key={task.id}
        markdown={task.descriptionMd}
        revision={task.revision}
        mentions={mentions}
        refTitles={refTitles}
        onOpenRef={onOpenRef}
        {...(defaultEditing === undefined ? {} : { defaultEditing })}
        onSave={
          onChange
            ? (descriptionMd, baseRevision) => {
                onChange({ descriptionMd }, baseRevision);
              }
            : undefined
        }
      />
      )}
    </section>
  );
}
