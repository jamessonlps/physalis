import { m } from '@physalis/i18n';
import { backupFieldError, BackupSettingsScreen, toast, type BackupFormField } from '@physalis/ui';
import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';

import { screenStateOf, useBackup, useBackupActions, useBackupFolders, useClock, useRetry } from '../../../data/hooks';

export const Route = createFileRoute('/_app/settings/backup')({ component: BackupRoute });

function BackupRoute() {
  const backup = useBackup();
  const actions = useBackupActions();
  const folders = useBackupFolders();
  const { now } = useClock();
  const retry = useRetry();
  const [saves, setSaves] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<BackupFormField, string>>>({});
  const [requesting, setRequesting] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  return (
    <BackupSettingsScreen
      key={saves}
      state={screenStateOf(backup)}
      backup={backup.data ?? null}
      now={now}
      saving={saving}
      saveError={saveError}
      fieldErrors={fieldErrors}
      requestingValidation={requesting}
      validationError={validationError}
      folderBrowser={folders.state}
      onBrowseFolder={folders.browse}
      onRetry={retry}
      onSave={(input) => {
        setSaving(true);
        setSaveError(null);
        setFieldErrors({});
        void actions.saveDestination(input).then((result) => {
          setSaving(false);
          if (result.ok) {
            setSaves((count) => count + 1);
            toast.success(m.backup.toastSaved, {
              description: input.kind === 'folder' ? m.backup.toastFolderSaved : m.backup.toastS3Saved,
            });
            return;
          }
          if (result.reason === 'service-unavailable') {
            setSaveError(m.backup.saveServiceUnavailable);
            return;
          }
          if (result.reason === 'not-a-folder') {
            setSaveError(m.backup.saveNotFolder);
            return;
          }
          if (result.reason === 'invalid') {
            setFieldErrors(Object.fromEntries(result.issues.map((issue) => [issue.field, backupFieldError(issue.field, issue.code)])));
            setSaveError(m.backup.saveInvalidFields);
            return;
          }
          setSaveError(result.reason === 'not-found' ? m.backup.saveWorkspaceNotFound : m.backup.saveFailed({ traceId: result.traceId }));
        });
      }}
      onValidate={() => {
        setRequesting(true);
        setValidationError(null);
        void actions.requestValidation().then((result) => {
          setRequesting(false);
          if (result.ok) return;
          setValidationError(
            result.reason === 'not-found' ? m.backup.validationWorkspaceNotFound : m.backup.requestValidationFailed({ traceId: result.traceId }),
          );
        });
      }}
    />
  );
}
