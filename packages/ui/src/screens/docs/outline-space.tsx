import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { ChevronDownIcon, ChevronRightIcon, ChevronUpIcon, FolderIcon, ListIcon } from 'lucide-react';
import { useId } from 'react';

import { AppLink } from '#components/link';
import { DocPresence } from '#domain/doc-presence';
import { SpaceMark } from '#domain/space-mark';
import { DOCS_PER_GROUP, docsWithin, foldersWithoutDocs, hiddenDocCount, latestDoc, type DocGroup } from '#lib/docs-outline';
import { focusRing } from '#lib/styles';

import { EditedAt, OutlineDocRow } from './outline-doc-row';
import type { DocsOutline } from './use-docs-outline';

const FOLDER_INDENT = ['', 'ml-3 @2xl:ml-5.5', 'ml-6 @2xl:ml-11', 'ml-9 @2xl:ml-16.5', 'ml-12 @2xl:ml-22'] as const;
const DOCS_INDENT = ['ml-7 @2xl:ml-9.5', 'ml-10 @2xl:ml-15', 'ml-13 @2xl:ml-20.5', 'ml-16 @2xl:ml-26', 'ml-19 @2xl:ml-31.5'] as const;
const SPACE_DOCS_INDENT = 'ml-4';
const FOLDER_HEADING = ['h3', 'h4', 'h5', 'h6', 'h6'] as const;

type OutlineDepth = 0 | 1 | 2 | 3 | 4;

const NEXT_DEPTH: Readonly<Record<OutlineDepth, OutlineDepth>> = { 0: 1, 1: 2, 2: 3, 3: 4, 4: 4 };

interface GroupProps {
  group: DocGroup;
  outline: DocsOutline;
  now: string;
}

function CollapsedSummary({ group, now }: { group: DocGroup; now: string }) {
  const docs = docsWithin(group);
  const editors = docs.flatMap((doc) => doc.editors);
  if (editors.length > 0) return <DocPresence editors={editors} className="max-w-1/2 text-xs @2xl:w-71 @2xl:max-w-none @2xl:shrink-0" />;
  const latest = latestDoc(docs);
  return latest ? <EditedAt at={latest.updatedAt} now={now} /> : null;
}

function GroupHeader({
  group,
  outline,
  now,
  heading: Heading,
  className,
  nameClassName,
}: GroupProps & { heading: 'h2' | (typeof FOLDER_HEADING)[number]; className: string; nameClassName: string }) {
  const open = outline.isOpen(group);
  const Icon = group.kind === 'list' ? ListIcon : FolderIcon;
  return (
    <div className={cn('flex items-center gap-1.5 pr-2 transition-colors duration-fast', className)}>
      <Heading className="min-w-0">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            outline.toggleOpen(group);
          }}
          className={cn(
            'flex min-w-0 cursor-pointer scroll-mt-14 items-center gap-1.5 rounded-xs text-left after:absolute after:inset-0',
            focusRing,
          )}
        >
          <ChevronRightIcon aria-hidden className={cn('size-4 shrink-0 text-muted-foreground transition-transform duration-fast', open && 'rotate-90')} />
          {group.kind === 'space' ? (
            <SpaceMark name={group.name} size="md" />
          ) : (
            <Icon aria-hidden className={cn('size-4 shrink-0 text-muted-foreground', group.kind === 'folder' && 'fill-muted-foreground/20')} />
          )}
          <span className={cn('min-w-0 break-words text-foreground', nameClassName)}>{group.name}</span>
        </button>
      </Heading>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        <span aria-hidden>{group.total}</span>
        <span className="sr-only">{m.docs.count({ count: group.total })}</span>
      </span>
      <span aria-hidden className="flex-1" />
      {open ? null : <CollapsedSummary group={group} now={now} />}
    </div>
  );
}

function GroupDocs({ group, outline, now, className }: GroupProps & { className: string }) {
  const listId = useId();
  if (group.docs.length === 0) return null;
  const hidden = hiddenDocCount(group.docs.length);
  const expanded = outline.showsAllDocs(group);
  const more = m.docs.moreDocs({ count: hidden });
  const Chevron = expanded ? ChevronUpIcon : ChevronDownIcon;
  return (
    <div className={className}>
      <ul id={listId}>
        {(hidden === 0 || expanded ? group.docs : group.docs.slice(0, DOCS_PER_GROUP)).map((doc) => (
          <OutlineDocRow key={doc.id} doc={doc} term={outline.term} now={now} />
        ))}
      </ul>
      {hidden === 0 ? null : (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-label={expanded ? m.docs.fewerDocsIn({ name: group.name }) : m.docs.moreDocsIn({ more, name: group.name })}
          onClick={() => {
            outline.toggleAllDocs(group);
          }}
          className={cn(
            'flex min-h-row w-full cursor-pointer items-center gap-1.5 border-b border-border pr-2 pl-1.5 text-left text-sm font-semibold text-primary transition-colors duration-fast hover:bg-accent/40',
            focusRing,
          )}
        >
          <Chevron aria-hidden className="size-4 shrink-0" />
          {expanded ? m.docs.fewerDocs : more}
        </button>
      )}
    </div>
  );
}

function FolderGroup({ group, depth, outline, now }: GroupProps & { depth: OutlineDepth }) {
  if (group.total === 0) return null;
  return (
    <div data-slot="doc-folder" className={cn(depth === 0 && 'pt-2')}>
      <GroupHeader
        group={group}
        outline={outline}
        now={now}
        heading={FOLDER_HEADING[depth]}
        className={cn('relative min-h-row border-b border-border py-1 hover:bg-accent/40', FOLDER_INDENT[depth])}
        nameClassName="text-base font-semibold"
      />
      {outline.isOpen(group) ? (
        <>
          <GroupDocs group={group} outline={outline} now={now} className={DOCS_INDENT[depth]} />
          {group.groups.map((child) => (
            <FolderGroup key={child.key} group={child} depth={NEXT_DEPTH[depth]} outline={outline} now={now} />
          ))}
        </>
      ) : null}
    </div>
  );
}

function FoldersWithoutDocs({ group }: { group: DocGroup }) {
  const folders = foldersWithoutDocs(group.groups);
  if (folders.length === 0) return null;
  return (
    <p className="flex flex-wrap gap-x-2 gap-y-1 pt-3 pl-5.5 text-xs text-muted-foreground">
      <span>{m.docs.foldersWithoutDocs}</span>
      {folders.map((folder) => (
        <AppLink
          key={folder.id}
          to={{ kind: 'docs', location: { kind: 'folder', id: folder.id } }}
          className={cn('rounded-xs underline decoration-border underline-offset-4 hover:text-foreground', focusRing)}
        >
          {folder.path.join(' › ')}
        </AppLink>
      ))}
    </p>
  );
}

export function OutlineSpace({ group, outline, now }: GroupProps) {
  return (
    <section data-slot="doc-space" aria-label={group.name}>
      <GroupHeader
        group={group}
        outline={outline}
        now={now}
        heading="h2"
        className="sticky top-0 z-sticky min-h-11 border-b border-foreground bg-background py-1.5 hover:bg-accent"
        nameClassName="pl-0.5 text-xl font-bold tracking-tight"
      />
      {outline.isOpen(group) ? (
        <>
          {group.total === 0 ? <p className="py-2 pl-5.5 text-sm text-muted-foreground">{m.docs.emptyIn({ name: group.name })}</p> : null}
          <GroupDocs group={group} outline={outline} now={now} className={SPACE_DOCS_INDENT} />
          {group.groups.map((child) => (
            <FolderGroup key={child.key} group={child} depth={0} outline={outline} now={now} />
          ))}
          <FoldersWithoutDocs group={group} />
        </>
      ) : null}
    </section>
  );
}
