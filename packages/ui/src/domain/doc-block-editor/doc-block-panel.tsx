import { m } from '@physalis/i18n';
import { cn } from 'cn';
import {
  CheckIcon,
  CircleAlertIcon,
  CloudOffIcon,
  LoaderCircleIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from 'lucide-react';
import { lazy, Suspense, useState, type ReactNode } from 'react';
import type { Doc } from 'yjs';

import { Button } from '#components/button';
import { Skeleton } from '#components/skeleton';
import { MarkdownText } from '#domain/markdown';
import {
  docBlockIndicator,
  type DocBlockIndicatorKind,
  type DocBlockLockReason,
  type DocBlockStatus,
  type DocScreenEditor,
} from '#lib/doc-block-editor';

const LazyDocBlockEditor = lazy(() => import('./doc-block-editor').then((module) => ({ default: module.DocBlockEditor })));

const INDICATOR_ICON: Record<DocBlockIndicatorKind, { icon: LucideIcon; tone: string }> = {
  offline: { icon: CloudOffIcon, tone: 'text-warning' },
  connecting: { icon: LoaderCircleIcon, tone: 'text-muted-foreground' },
  syncing: { icon: LoaderCircleIcon, tone: 'text-muted-foreground' },
  synced: { icon: CircleAlertIcon, tone: 'text-muted-foreground' },
  saved: { icon: CheckIcon, tone: 'text-success' },
};

export function DocStatusIndicator({ status }: { status: DocBlockStatus }) {
  const { kind, label } = docBlockIndicator(status);
  const { icon: Icon, tone } = INDICATOR_ICON[kind];
  return (
    <span role="status" data-slot="doc-status" data-kind={kind} className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <Icon aria-hidden className={cn('size-3.5', tone)} />
      {label}
    </span>
  );
}

function TextSkeleton() {
  return (
    <div aria-busy className="flex flex-col gap-3">
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-11/12" />
      <Skeleton className="h-4 w-3/4" />
      <Skeleton className="mt-4 h-6 w-1/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-5/6" />
      <span className="sr-only">{m.docs.loadingText}</span>
    </div>
  );
}

function StatusBar({ status }: { status: DocBlockStatus }) {
  return (
    <div className="flex items-center justify-end rounded-lg border border-border bg-card px-3 py-2">
      <DocStatusIndicator status={status} />
    </div>
  );
}

function Notice({ tone, title, children, actions }: { tone: 'warning' | 'error'; title: string; children: ReactNode; actions?: ReactNode }) {
  const Icon = tone === 'error' ? CircleAlertIcon : TriangleAlertIcon;
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      data-slot="doc-notice"
      data-tone={tone}
      className={cn(
        'flex gap-3 rounded-lg border p-3 text-sm text-foreground',
        tone === 'error' ? 'border-destructive/40 bg-destructive/8' : 'border-warning/60 bg-warning/12',
      )}
    >
      <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', tone === 'error' ? 'text-destructive' : 'text-warning')} />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-col gap-0.5">
          <p className="font-bold">{title}</p>
          <p className="text-pretty">{children}</p>
        </div>
        {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
      </div>
    </div>
  );
}

const LOCK_NOTICE: Record<DocBlockLockReason, { tone: 'warning' | 'error'; title: string; body: string }> = {
  schema_outdated: {
    tone: 'warning',
    title: m.docs.lockOutdatedTitle,
    body: m.docs.lockOutdatedBody,
  },
  schema_unsupported: {
    tone: 'warning',
    title: m.docs.lockUnsupportedTitle,
    body: m.docs.lockUnsupportedBody,
  },
  too_big: {
    tone: 'warning',
    title: m.docs.lockTooBigTitle,
    body: m.docs.lockTooBigBody,
  },
  forbidden: {
    tone: 'error',
    title: m.docs.lockForbiddenTitle,
    body: m.docs.lockForbiddenBody,
  },
};

export interface DocBlockPanelProps {
  doc: { title: string; contentMd: string };
  editor: DocScreenEditor;
  onOpenRef?: ((ref: string) => void) | undefined;
  onOpenTask?: ((ref: string) => void) | undefined;
  onOpenDoc?: ((ref: string) => void) | undefined;
}

export function DocBlockPanel({ doc, editor, onOpenRef, onOpenTask, onOpenDoc }: DocBlockPanelProps) {
  const [syncedDoc, setSyncedDoc] = useState<Doc | null>(null);
  if (editor.status.synced && syncedDoc !== editor.ydoc) setSyncedDoc(editor.ydoc);

  if (editor.lock) {
    const notice = LOCK_NOTICE[editor.lock];
    return (
      <div data-slot="doc-block-panel" className="flex flex-col gap-5">
        <Notice
          tone={notice.tone}
          title={notice.title}
          actions={
            editor.lock === 'schema_outdated' && editor.onReload ? (
              <Button variant="outline" size="sm" onClick={editor.onReload}>
                {m.docs.reloadPage}
              </Button>
            ) : null
          }
        >
          {notice.body}
        </Notice>
        {doc.contentMd.trim() === '' ? null : (
          <MarkdownText variant="doc" refs docRefs {...(onOpenRef ? { onOpenRef } : {})}>
            {doc.contentMd}
          </MarkdownText>
        )}
      </div>
    );
  }

  if (!editor.status.synced && syncedDoc !== editor.ydoc) {
    return (
      <div data-slot="doc-block-panel" className="flex flex-col gap-5">
        <StatusBar status={editor.status} />
        <TextSkeleton />
      </div>
    );
  }

  return (
    <div data-slot="doc-block-panel" className="flex flex-col gap-5">
      {editor.status.connection === 'disconnected' ? (
        <Notice tone="warning" title={m.docs.statusOffline}>
          {m.docs.offlineBody}
        </Notice>
      ) : null}
      <Suspense
        fallback={
          <>
            <StatusBar status={editor.status} />
            <TextSkeleton />
          </>
        }
      >
        <LazyDocBlockEditor
          ydoc={editor.ydoc}
          label={doc.title}
          status={<DocStatusIndicator status={editor.status} />}
          mentionCandidates={editor.mentionCandidates}
          onMentionQueryChange={editor.onMentionQueryChange}
          onOpenTask={onOpenTask}
          onOpenDoc={onOpenDoc}
        />
      </Suspense>
    </div>
  );
}
