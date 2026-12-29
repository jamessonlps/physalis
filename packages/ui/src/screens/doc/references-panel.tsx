import { m } from '@physalis/i18n';
import type { ReactNode } from 'react';

import { Button } from '#components/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '#components/sheet';
import { Skeleton } from '#components/skeleton';
import type { DependencySearch } from '#domain/dependency-picker';
import { ItemLinkPicker } from '#domain/item-link-picker';
import { ReferenceList } from '#domain/reference-list';
import type { ItemLinkTarget, ItemReferenceRow } from '#lib/domain';
import {
  DOC_REFERENCES_CITED_EMPTY,
  DOC_REFERENCES_CITED_TITLE,
  DOC_REFERENCES_DESCRIPTION,
  DOC_REFERENCES_LINKED_EMPTY,
  DOC_REFERENCES_LINKED_TITLE,
  DOC_REFERENCES_MENTIONED_EMPTY,
  DOC_REFERENCES_MENTIONED_TITLE,
  DOC_REFERENCES_TITLE,
  docReferenceSections,
  MENTION_ONLY_NOTE,
  referenceBody,
  REFERENCES_ERROR,
  RETRY_LABEL,
  showMoreLabel,
} from '#lib/references';

export interface DocScreenReferences {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  state: 'loading' | 'ready' | 'error';
  items: ItemReferenceRow[];
  total: number;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  onRetry?: () => void;
  candidates?: ItemLinkTarget[];
  search?: DependencySearch;
  onLinkTask?: (ref: string) => void;
  onUnlinkTask?: (linkId: string, ref: string) => void;
}

function Section({ title, count, aside, children }: { title: string; count: number; aside?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-1">
      <div className="flex min-h-8 items-center gap-2">
        <h3 className="text-sm font-bold text-foreground">{title}</h3>
        {count > 0 ? <span className="text-xs text-muted-foreground tabular-nums">{count}</span> : null}
        {aside}
      </div>
      {children}
    </section>
  );
}

function EmptyLine({ children }: { children: string }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}

export function ReferencesPanel({
  references,
  onOpenTask,
  onOpenDoc,
}: {
  references: DocScreenReferences;
  onOpenTask: ((ref: string) => void) | undefined;
  onOpenDoc: ((ref: string) => void) | undefined;
}) {
  const body = referenceBody(references.state, references.items.length);
  const sections = docReferenceSections(references.items);
  const open = (ref: string) => {
    if (ref.startsWith('DOC-')) onOpenDoc?.(ref);
    else onOpenTask?.(ref);
  };
  const hasMentions = sections.mentionedIn.length > 0 || sections.cited.length > 0;
  return (
    <Sheet open={references.open} onOpenChange={references.onOpenChange}>
      <SheetContent side="right" className="sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{DOC_REFERENCES_TITLE}</SheetTitle>
          <SheetDescription>{DOC_REFERENCES_DESCRIPTION}</SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 pb-6">
          {body === 'loading' ? (
            <div aria-busy className="flex flex-col gap-2">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-5/6" />
              <Skeleton className="h-9 w-2/3" />
              <span className="sr-only">{m.docs.referencesLoading}</span>
            </div>
          ) : null}
          {body === 'error' ? (
            <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
              <p className="text-muted-foreground">{REFERENCES_ERROR}</p>
              {references.onRetry ? (
                <Button variant="outline" size="xs" onClick={references.onRetry}>
                  {RETRY_LABEL}
                </Button>
              ) : null}
            </div>
          ) : null}
          {body === 'empty' || body === 'list' ? (
            <>
              <Section
                title={DOC_REFERENCES_LINKED_TITLE}
                count={sections.linkedTasks.length}
                aside={
                  references.onLinkTask ? (
                    <span className="ml-auto">
                      <ItemLinkPicker
                        kind="task"
                        candidates={references.candidates ?? []}
                        existing={sections.linkedTasks.map((row) => row.ref)}
                        {...(references.search ? { search: references.search } : {})}
                        onAdd={references.onLinkTask}
                      />
                    </span>
                  ) : null
                }
              >
                {sections.linkedTasks.length === 0 ? (
                  <EmptyLine>{DOC_REFERENCES_LINKED_EMPTY}</EmptyLine>
                ) : (
                  <ReferenceList items={sections.linkedTasks} marks={false} onOpen={open} onUnlink={references.onUnlinkTask} />
                )}
              </Section>
              <Section title={DOC_REFERENCES_MENTIONED_TITLE} count={sections.mentionedIn.length}>
                {sections.mentionedIn.length === 0 ? (
                  <EmptyLine>{DOC_REFERENCES_MENTIONED_EMPTY}</EmptyLine>
                ) : (
                  <ReferenceList items={sections.mentionedIn} marks={false} onOpen={open} />
                )}
              </Section>
              <Section title={DOC_REFERENCES_CITED_TITLE} count={sections.cited.length}>
                {sections.cited.length === 0 ? (
                  <EmptyLine>{DOC_REFERENCES_CITED_EMPTY}</EmptyLine>
                ) : (
                  <ReferenceList items={sections.cited} marks={false} onOpen={open} />
                )}
              </Section>
              {hasMentions ? <p className="text-xs text-muted-foreground">{MENTION_ONLY_NOTE}</p> : null}
              {references.hasMore && references.onLoadMore ? (
                <div>
                  <Button variant="outline" size="xs" loading={references.loadingMore ?? false} onClick={references.onLoadMore}>
                    {showMoreLabel(references.loadingMore ?? false)}
                  </Button>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}
