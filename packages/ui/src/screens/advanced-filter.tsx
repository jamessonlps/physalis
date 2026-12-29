import { m } from '@physalis/i18n';
import { SparklesIcon, PencilIcon, SlidersHorizontalIcon, XIcon } from 'lucide-react';
import { useState } from 'react';

import { Button } from '#components/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '#components/dialog';
import { Input } from '#components/input';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover';
import { RichMessage } from '#components/rich-message';
import { AiSuggestion } from '#domain/ai-suggestion';
import { FilterBuilder, FilterSummary } from '#domain/filter-builder';
import type { Actor, CustomFieldDef, FilterAi, FilterGroup, ListViewOptions, Status, Tag } from '#lib/domain';
import { countConditions, starterFilter, type FilterContext } from '#lib/filter';

export interface AdvancedFilterOptions {
  today: string;
  statuses: Status[];
  assignees: Actor[];
  ai?: FilterAi;
  defaultDraft?: { filter: FilterGroup; phrase: string | null };
  defaultAiOpen?: boolean;
}

const EXAMPLES = [m.lists.exampleUrgent, m.lists.exampleBugs, m.lists.exampleBlocked];

interface AdvancedFilterProps {
  options: AdvancedFilterOptions;
  view: ListViewOptions;
  tags: Tag[];
  fields: CustomFieldDef[];
  onViewChange: (patch: Partial<ListViewOptions>) => void;
  controller: AdvancedFilterController;
}

export interface AdvancedFilterController {
  draft: FilterGroup | null;
  setDraft: (draft: FilterGroup) => void;
  phrase: string | null;
  edit: () => void;
  review: (filter: FilterGroup, phrase: string) => void;
  close: () => void;
}

export function useAdvancedFilter(
  options: AdvancedFilterOptions | undefined,
  view: ListViewOptions,
  fields: CustomFieldDef[],
): AdvancedFilterController {
  const [draft, setDraft] = useState<FilterGroup | null>(options?.defaultDraft?.filter ?? null);
  const [phrase, setPhrase] = useState<string | null>(options?.defaultDraft?.phrase ?? null);
  return {
    draft,
    setDraft,
    phrase,
    edit: () => {
      setPhrase(null);
      setDraft(view.filter ?? starterFilter(fields));
    },
    review: (filter, from) => {
      setPhrase(from);
      setDraft(filter);
    },
    close: () => {
      setDraft(null);
      setPhrase(null);
    },
  };
}

export function AdvancedFilterButtons({ options, view, tags, fields, controller }: Omit<AdvancedFilterProps, 'onViewChange'>) {
  const { ai } = options;
  const [text, setText] = useState(ai?.phrase ?? '');
  const [aiOpen, setAiOpen] = useState(options.defaultAiOpen ?? false);
  const context: FilterContext = { statuses: options.statuses, assignees: options.assignees, tags, fields };
  const active = view.filter === null ? 0 : countConditions(view.filter);
  const run = ai?.run;
  const generating = run?.status === 'generating';

  return (
    <>
      <Button variant={active > 0 ? 'secondary' : 'outline'} size="sm" onClick={controller.edit}>
        <SlidersHorizontalIcon />
        {m.lists.advancedButton}
        {active > 0 ? <span className="text-primary tabular-nums">{active}</span> : null}
      </Button>

      {ai ? (
        <Popover open={aiOpen} onOpenChange={setAiOpen}>
          <PopoverTrigger asChild>
            <Button variant="outline" size="sm">
              <SparklesIcon />
              {m.lists.filterWithAi}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="flex w-chat max-w-full flex-col gap-3">
            <form
              className="flex flex-col gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const next = text.trim();
                if (next !== '' && !generating) ai.onGenerate(next);
              }}
            >
              <label htmlFor="filter-by-phrase" className="text-sm font-semibold">
                {m.lists.describeFilter}
              </label>
              <Input
                id="filter-by-phrase"
                placeholder={m.lists.sentencePlaceholder}
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                }}
              />
              <div className="flex flex-wrap items-center gap-1.5">
                {EXAMPLES.map((example) => (
                  <Button
                    key={example}
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      setText(example);
                    }}
                  >
                    {example}
                  </Button>
                ))}
              </div>
              <div className="flex justify-end">
                <Button type="submit" size="sm" disabled={text.trim() === '' || generating} loading={generating}>
                  {m.lists.generateFilter}
                </Button>
              </div>
            </form>

            {run && run.status !== 'idle' ? (
              <AiSuggestion
                state={run.status}
                generatingLabel={m.lists.aiGenerating}
                readyLabel={m.lists.aiReady}
                {...(run.status === 'ready' ? { basis: run.basis } : {})}
                {...(run.status === 'error' ? { error: run.message } : {})}
                acceptLabel={m.lists.aiAccept}
                acceptNote={m.lists.aiAcceptNote}
                onAccept={() => {
                  if (run.status !== 'ready') return;
                  controller.review(run.result, ai.phrase);
                  setAiOpen(false);
                  ai.onDiscard();
                }}
                onRegenerate={() => {
                  ai.onGenerate(ai.phrase);
                }}
                onRetry={() => {
                  ai.onGenerate(ai.phrase);
                }}
                onDiscard={ai.onDiscard}
              >
                {run.status === 'ready' ? (
                  <div className="flex flex-col gap-1">
                    <FilterSummary filter={run.result} context={context} />
                    <p className="text-xs text-muted-foreground">{m.lists.conditionCount({ count: countConditions(run.result) })}</p>
                  </div>
                ) : null}
              </AiSuggestion>
            ) : null}
          </PopoverContent>
        </Popover>
      ) : null}

    </>
  );
}

export function AdvancedFilterDialog({ options, view, tags, fields, onViewChange, controller }: AdvancedFilterProps) {
  const { draft, phrase, close } = controller;
  return (
    <Dialog
      open={draft !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{m.lists.advancedFilter}</DialogTitle>
          <DialogDescription>{m.lists.advancedDescription}</DialogDescription>
        </DialogHeader>
        {phrase !== null ? (
          <p role="status" className="rounded-lg border border-actor-agent/40 bg-actor-agent/8 px-3 py-2 text-sm text-pretty">
            <RichMessage
              text={m.lists.brainBuilt}
              marks={{
                strong: (children) => <span className="font-bold">{children}</span>,
                phrase: () => phrase,
              }}
            />
          </p>
        ) : null}
        {draft ? (
          <FilterBuilder
            value={draft}
            onChange={controller.setDraft}
            statuses={options.statuses}
            assignees={options.assignees}
            tags={tags}
            fields={fields}
            today={options.today}
          />
        ) : null}
        <DialogFooter>
          {view.filter !== null ? (
            <Button
              variant="ghost"
              className="sm:mr-auto"
              onClick={() => {
                onViewChange({ filter: null });
                close();
              }}
            >
              {m.lists.removeAdvancedFilter}
            </Button>
          ) : null}
          <Button variant="ghost" onClick={close}>
            {m.common.cancel}
          </Button>
          <Button
            onClick={() => {
              if (draft === null) return;
              onViewChange({ filter: countConditions(draft) > 0 ? draft : null });
              close();
            }}
          >
            {m.lists.applyFilter}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function AdvancedFilterBar({ options, view, tags, fields, onViewChange, controller }: AdvancedFilterProps) {
  if (view.filter === null || countConditions(view.filter) === 0) return null;
  const context: FilterContext = { statuses: options.statuses, assignees: options.assignees, tags, fields };
  return (
    <div data-slot="advanced-filter-bar" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span className="font-semibold text-muted-foreground">{m.lists.advancedFilter}</span>
      <FilterSummary filter={view.filter} context={context} className="min-w-0 flex-1 basis-64" />
      <Button variant="ghost" size="xs" onClick={controller.edit}>
        <PencilIcon />
        {m.common.edit}
      </Button>
      <Button
        variant="ghost"
        size="xs"
        onClick={() => {
          onViewChange({ filter: null });
        }}
      >
        <XIcon />
        {m.lists.remove}
      </Button>
    </div>
  );
}
