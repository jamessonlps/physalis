import { m } from '@physalis/i18n';
import { DocScreen, toast, type DocScreenProps, type DocScreenState } from '@physalis/ui';
import { createFileRoute } from '@tanstack/react-router';
import { useEffect, useMemo } from 'react';

import { useDocLifecycle } from '../../../containers/use-doc-lifecycle';
import { useDocReferencesPanel } from '../../../containers/use-doc-references';
import { useDocVersionsPanel } from '../../../containers/use-doc-versions';
import { useDocWrites } from '../../../containers/use-doc-navigation';
import { failureDescription } from '../../../containers/use-task-actions';
import { useTaskNavigation } from '../../../containers/use-task-navigation';
import { useAttachmentActions, useAttachments, useClock, useDoc, useDocEditor, useRetry } from '../../../data/hooks';

export const Route = createFileRoute('/_app/docs/$ref')({ component: DocRoute });

function DocRoute() {
  const { ref } = Route.useParams();
  const result = useDoc(ref);
  const editor = useDocEditor(ref);
  const { now } = useClock();
  const writes = useDocWrites();
  const lifecycle = useDocLifecycle();
  const attachmentOwner = { kind: 'doc', id: ref, ref } as const;
  const attachments = useAttachmentActions(attachmentOwner);
  const attachmentsResult = useAttachments(attachmentOwner);
  const { openTask } = useTaskNavigation();
  const retry = useRetry();
  const versions = useDocVersionsPanel(ref, (editor?.lock ?? null) !== null);
  const references = useDocReferencesPanel(ref);
  const attachmentList = attachmentsResult.status === 'success' ? attachmentsResult.data : null;
  const attachmentsFailed = attachmentsResult.status === 'error';
  const found = result.data ?? null;
  const doc = useMemo(() => (found !== null && attachmentList !== null ? { ...found, attachments: attachmentList } : found), [found, attachmentList]);
  useEffect(() => {
    if (attachmentsFailed) toast.error(m.docs.attachmentsFailedTitle, { description: m.docs.attachmentsFailedDescription });
  }, [attachmentsFailed, ref]);
  const state: DocScreenState =
    result.status === 'pending' ? 'loading' : result.status === 'error' ? 'error' : doc ? 'ready' : 'not-found';

  const common: DocScreenProps = {
    state,
    doc,
    requestedId: ref,
    importsAvailable: true,
    now,
    onRename: (title) => {
      writes.rename(ref, title);
    },
    onCopyLink: () => {
      void navigator.clipboard.writeText(window.location.href).then(
        () => {
          toast(m.docs.linkCopied, { description: window.location.href });
        },
        () => {
          toast.error(m.common.copyFailedTitle, { description: m.common.copyFailedDescription });
        },
      );
    },
    onArchive: () => {
      lifecycle.archive(ref, { leave: true });
    },
    onDelete: () => {
      lifecycle.remove(ref, { leave: true });
    },
    onOpenTask: openTask,
    onOpenDoc: writes.openDoc,
    onUploadFiles: (files) => {
      void attachments.upload(files);
    },
    onRetryUpload: (id) => {
      void attachments.retry(id);
    },
    onRemoveAttachment: (id) => {
      const removed = doc?.attachments.find((item) => item.id === id);
      void attachments.remove(id).then((outcome) => {
        if (!outcome.ok) {
          toast.error(m.docs.attachmentRemoveFailed, {
            description: failureDescription(outcome.reason === 'failed' ? outcome.traceId : null),
          });
          return;
        }
        if (removed?.status === 'ready') toast(m.docs.attachmentRemoved, { description: removed.name });
      });
    },
    onRetry: retry,
    versions,
    references,
  };

  return editor === null ? <DocScreen {...common} /> : <DocScreen {...common} editor={editor} />;
}
