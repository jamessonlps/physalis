import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { PencilIcon } from 'lucide-react';
import { useMemo, useState } from 'react';

import { Button } from '#components/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '#components/tabs';
import { MarkdownText } from '#domain/markdown';
import { MentionTextarea, type MentionSearch } from '#domain/mention-textarea';
import { MENTION_HINT } from '#lib/mention';
import { focusRing } from '#lib/styles';

import { Empty } from './shared';

export function Description({
  markdown,
  revision,
  onSave,
  mentions,
  refTitles,
  onOpenRef,
  defaultEditing = false,
}: {
  markdown: string;
  revision: number;
  onSave?: ((markdown: string, baseRevision: number) => void) | undefined;
  mentions?: MentionSearch | undefined;
  refTitles?: Readonly<Record<string, string>> | undefined;
  onOpenRef?: ((ref: string) => void) | undefined;
  defaultEditing?: boolean;
}) {
  const [editing, setEditing] = useState(defaultEditing);
  const [chosen, setChosen] = useState<Readonly<Record<string, string>>>({});
  const titles = useMemo(() => ({ ...refTitles, ...chosen }), [refTitles, chosen]);
  const [draft, setDraft] = useState(markdown);
  const [baseRevision, setBaseRevision] = useState(revision);

  function startEditing(initial: string) {
    setDraft(initial);
    setBaseRevision(revision);
    setEditing(true);
  }
  const isEmpty = markdown.trim() === '';

  if (editing && onSave) {
    return (
      <Tabs defaultValue="write">
        <div className="flex items-center justify-between gap-2">
          <TabsList>
            <TabsTrigger value="write">{m.tasks.write}</TabsTrigger>
            <TabsTrigger value="preview">{m.tasks.preview}</TabsTrigger>
          </TabsList>
          <span className="hidden text-xs text-muted-foreground sm:inline">
            {mentions ? m.tasks.markdownWithHint({ hint: MENTION_HINT }) : m.tasks.markdownFeatures}
          </span>
        </div>
        <TabsContent value="write">
          <MentionTextarea
            autoFocus
            aria-label={m.tasks.descriptionMarkdown}
            className="min-h-48"
            value={draft}
            onValueChange={setDraft}
            mentions={mentions}
            onChoose={(option) => {
              setChosen((current) => ({ ...current, [option.ref]: option.title }));
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                setEditing(false);
              }
            }}
          />
        </TabsContent>
        <TabsContent value="preview" className="min-h-48 rounded-md border border-border px-3 py-2">
          {draft.trim() === '' ? (
            <Empty>{m.tasks.nothingToPreview}</Empty>
          ) : (
            <MarkdownText refs docRefs refTitles={titles}>
              {draft}
            </MarkdownText>
          )}
        </TabsContent>
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setEditing(false);
            }}
          >
            {m.common.cancel}
          </Button>
          <Button
            size="sm"
            onClick={() => {
              onSave(draft, baseRevision);
              setEditing(false);
            }}
          >
            {m.tasks.saveDescription}
          </Button>
        </div>
      </Tabs>
    );
  }

  return (
    <div className="group/description relative">
      {isEmpty ? (
        onSave ? (
          <button
            type="button"
            onClick={() => {
              startEditing('');
            }}
            className={cn(
              'w-full cursor-text rounded-md border border-dashed border-input px-3 py-4 text-left text-sm text-muted-foreground hover:bg-accent/40',
              focusRing,
            )}
          >
            {m.tasks.addDescription}
          </button>
        ) : (
          <Empty>{m.tasks.noDescription}</Empty>
        )
      ) : (
        <>
          <MarkdownText refs docRefs refTitles={titles} {...(onOpenRef ? { onOpenRef } : {})}>
            {markdown}
          </MarkdownText>
          {onSave ? (
            <Button
              variant="outline"
              size="xs"
              className="absolute -top-9 right-0"
              onClick={() => {
                startEditing(markdown);
              }}
            >
              <PencilIcon />
              {m.common.edit}
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}
