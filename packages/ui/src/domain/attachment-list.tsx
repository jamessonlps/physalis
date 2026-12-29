import { m } from '@physalis/i18n';
import { cn } from 'cn';
import {
  ArchiveIcon,
  CircleAlertIcon,
  DownloadIcon,
  ExternalLinkIcon,
  EyeIcon,
  FileIcon,
  FileTextIcon,
  ImageIcon,
  RotateCcwIcon,
  XIcon,
  type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';

import { Button } from '#components/button';
import { ConfirmDialog } from '#components/confirm-dialog';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '#components/dialog';
import { Progress } from '#components/progress';
import type { Attachment } from '#lib/domain';
import { formatRelativeTime } from '#lib/format';
import { focusRing } from '#lib/styles';
import { attachmentKind, formatBytes, hasPreview, type AttachmentKind } from '#lib/workspace';

import { actorLabel } from './actor-avatar';

interface AttachmentListProps {
  attachments: Attachment[];
  /** Now (ISO 8601), for "5 min ago". */
  now: string;
  /** Removing a ready attachment asks for confirmation; cancelling an upload or dismissing a failure does not. Without this function, the list is read-only. */
  onRemove?: (id: string) => void;
  onRetry?: (id: string) => void;
  /** Preview open on mount (for stories). */
  defaultPreviewId?: string;
  className?: string;
}

const KIND_ICON: Record<AttachmentKind, LucideIcon> = {
  image: ImageIcon,
  pdf: FileTextIcon,
  text: FileTextIcon,
  archive: ArchiveIcon,
  other: FileIcon,
};

const KIND_LABEL: Record<AttachmentKind, string> = {
  image: m.tasks.kindImage,
  pdf: m.tasks.kindPdf,
  text: m.tasks.kindText,
  archive: m.tasks.kindArchive,
  other: m.tasks.kindOther,
};

function Thumb({ attachment }: { attachment: Attachment }) {
  const kind = attachmentKind(attachment.mime, attachment.name);
  const Icon = KIND_ICON[kind];
  if (kind === 'image' && attachment.previewUrl !== null && attachment.status === 'ready') {
    return <img src={attachment.previewUrl} alt="" className="size-10 shrink-0 rounded-sm border border-border object-cover" />;
  }
  return (
    <span
      aria-hidden
      className={cn(
        'flex size-10 shrink-0 flex-col items-center justify-center gap-0.5 rounded-sm border border-border bg-secondary text-muted-foreground',
        attachment.status === 'failed' && 'border-destructive/40 bg-destructive/8 text-destructive',
      )}
    >
      <Icon className="size-4" />
      {kind === 'pdf' ? <span className="text-2xs leading-none font-bold">{m.tasks.pdfBadge}</span> : null}
    </span>
  );
}

function PreviewDialog({ attachment, onClose }: { attachment: Attachment | null; onClose: () => void }) {
  const kind = attachment ? attachmentKind(attachment.mime, attachment.name) : 'other';
  return (
    <Dialog
      open={attachment !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle className="truncate">{attachment?.name}</DialogTitle>
          <DialogDescription>
            {KIND_LABEL[kind]}, {attachment ? formatBytes(attachment.sizeBytes) : ''}
          </DialogDescription>
        </DialogHeader>
        {attachment?.previewUrl ? (
          <img
            src={attachment.previewUrl}
            alt={m.tasks.previewAlt({ name: attachment.name })}
            className="max-h-128 w-full rounded-md border border-border bg-secondary object-contain"
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function Row({
  attachment,
  now,
  onPreview,
  onRemove,
  onRetry,
}: {
  attachment: Attachment;
  now: string;
  onPreview: () => void;
  onRemove?: (() => void) | undefined;
  onRetry?: (() => void) | undefined;
}) {
  const { status } = attachment;
  const previewable = hasPreview(attachment);
  const kind = attachmentKind(attachment.mime, attachment.name);
  const opensInTab = previewable && kind === 'pdf';
  const downloadUrl = status === 'ready' ? (attachment.downloadUrl ?? null) : null;
  return (
    <li data-slot="attachment" data-status={status} className="flex items-center gap-3 border-b border-border py-2 pl-0.5">
      <Thumb attachment={attachment} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {opensInTab ? (
          <a
            href={attachment.previewUrl ?? undefined}
            target="_blank"
            rel="noopener noreferrer"
            className={cn('w-full min-w-0 truncate rounded-xs text-left text-base font-semibold hover:underline', focusRing)}
          >
            {attachment.name}
          </a>
        ) : previewable ? (
          <button
            type="button"
            onClick={onPreview}
            aria-label={m.tasks.viewPreview({ name: attachment.name })}
            className={cn('w-full min-w-0 cursor-pointer truncate rounded-xs text-left text-base font-semibold hover:underline', focusRing)}
          >
            {attachment.name}
          </button>
        ) : (
          <p className="truncate text-base font-semibold">{attachment.name}</p>
        )}

        {status === 'uploading' ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Progress
              value={attachment.progress}
              aria-label={m.tasks.uploadingName({ name: attachment.name })}
              className="max-w-40"
            />
            <span className="tabular-nums">{Math.round(attachment.progress)}%</span>
            <span>{m.tasks.uploadingSize({ size: formatBytes(attachment.sizeBytes) })}</span>
          </div>
        ) : null}

        {status === 'failed' ? (
          <p role="alert" className="flex items-center gap-1.5 text-xs text-destructive">
            <CircleAlertIcon aria-hidden className="size-3.5 shrink-0" />
            <span>{m.tasks.notAttached({ error: attachment.error ?? m.tasks.uploadFailed })}</span>
          </p>
        ) : null}

        {status === 'ready' ? (
          <p className="truncate text-xs text-muted-foreground">
            {KIND_LABEL[kind]} · {formatBytes(attachment.sizeBytes)} · {actorLabel(attachment.uploadedBy)}{' '}
            <time dateTime={attachment.at}>{formatRelativeTime(attachment.at, now)}</time>
          </p>
        ) : null}
      </div>

      {status === 'failed' && onRetry ? (
        <Button variant="outline" size="xs" onClick={onRetry}>
          <RotateCcwIcon />
          {m.common.tryAgain}
        </Button>
      ) : null}
      {opensInTab ? (
        <Button variant="ghost" size="icon-xs" className="text-muted-foreground" asChild>
          <a href={attachment.previewUrl ?? undefined} target="_blank" rel="noopener noreferrer" aria-label={m.tasks.openInNewTab({ name: attachment.name })}>
            <ExternalLinkIcon />
          </a>
        </Button>
      ) : previewable ? (
        <Button variant="ghost" size="icon-xs" aria-label={m.tasks.viewPreview({ name: attachment.name })} className="text-muted-foreground" onClick={onPreview}>
          <EyeIcon />
        </Button>
      ) : null}
      {downloadUrl !== null ? (
        <Button variant="ghost" size="icon-xs" className="text-muted-foreground" asChild>
          <a href={downloadUrl} download={attachment.name} aria-label={m.tasks.download({ name: attachment.name })}>
            <DownloadIcon />
          </a>
        </Button>
      ) : null}
      {onRemove ? (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={status === 'uploading' ? m.tasks.cancelUpload({ name: attachment.name }) : m.tasks.removeName({ name: attachment.name })}
          className="text-muted-foreground"
          onClick={onRemove}
        >
          <XIcon />
        </Button>
      ) : null}
    </li>
  );
}

function AttachmentList({ attachments, now, onRemove, onRetry, defaultPreviewId, className }: AttachmentListProps) {
  const [previewId, setPreviewId] = useState<string | null>(defaultPreviewId ?? null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const previewing = attachments.find((item) => item.id === previewId && attachmentKind(item.mime, item.name) === 'image') ?? null;
  const removing = attachments.find((item) => item.id === removingId) ?? null;

  return (
    <>
      <ul data-slot="attachment-list" className={cn('flex flex-col border-t border-border', className)}>
        {attachments.map((attachment) => (
          <Row
            key={attachment.id}
            attachment={attachment}
            now={now}
            onPreview={() => {
              setPreviewId(attachment.id);
            }}
            onRemove={
              onRemove
                ? () => {
                    if (attachment.status === 'ready') setRemovingId(attachment.id);
                    else onRemove(attachment.id);
                  }
                : undefined
            }
            onRetry={
              onRetry
                ? () => {
                    onRetry(attachment.id);
                  }
                : undefined
            }
          />
        ))}
      </ul>
      <PreviewDialog
        attachment={previewing}
        onClose={() => {
          setPreviewId(null);
        }}
      />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemovingId(null);
        }}
        title={removing ? m.tasks.removeNameQuestion({ name: removing.name }) : m.tasks.removeAttachmentQuestion}
        description={m.tasks.removeAttachmentDescription}
        confirmLabel={m.tasks.removeAttachment}
        cancelLabel={m.tasks.keepAttachment}
        onConfirm={() => {
          if (removing) onRemove?.(removing.id);
          setRemovingId(null);
        }}
      />
    </>
  );
}

export { AttachmentList, type AttachmentListProps };
