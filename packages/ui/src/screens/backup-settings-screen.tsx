import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { CircleAlertIcon, CircleCheckIcon, FolderIcon, HardDriveIcon, TriangleAlertIcon, type LucideIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { Button } from '#components/button';
import { Input } from '#components/input';
import { RadioCard, RadioGroup } from '#components/radio-group';
import { RichMessage } from '#components/rich-message';
import { Skeleton } from '#components/skeleton';
import { Switch } from '#components/switch';
import { EmptyState } from '#domain/empty-state';
import { FolderPicker } from '#domain/folder-picker';
import {
  BACKUP_DESTINATION_LABEL,
  BACKUP_LEVEL_LABEL,
  BACKUP_REASON_TEXT,
  backupErrorText,
  backupFolderLabel,
  backupValidationText,
  type BackupDestination,
  type BackupDestinationInput,
  type BackupDestinationKind,
  type BackupFormField,
  type BackupLevel,
  type BackupOverview,
  type BackupRun,
  type FolderBrowserState,
} from '#lib/backup';
import type { ScreenState } from '#lib/domain';
import { formatDateTime, formatRelativeTimeLong } from '#lib/format';
import { formatBytes } from '#lib/workspace';
import { Callout } from '#patterns/callout';
import { FormField } from '#patterns/form-field';
import { Section } from '#patterns/section';
import { SettingsLayout } from '#patterns/settings-layout';

export interface BackupSettingsScreenProps {
  state: ScreenState;
  /** Backup state; null while loading or if the read failed. */
  backup: BackupOverview | null;
  now: string;
  /** The request to save the destination is in progress. */
  saving?: boolean;
  /** Why the destination was not saved (the backup service unavailable, a failure), as a sentence. */
  saveError?: string | null;
  /** Errors the API pointed at in the fields of the S3 form. */
  fieldErrors?: Partial<Record<BackupFormField, string>>;
  /** The validation request is being sent. */
  requestingValidation?: boolean;
  /** Why the validation request was not made, as a sentence. */
  validationError?: string | null;
  /** The folder browser of the "Local folder" option: what it shows now (idle until the first read). */
  folderBrowser?: FolderBrowserState;
  /**
   * Opens a folder in the browser (the path relative to the root; `''` is the root). The screen calls it when it opens
   * the browser, with the chosen folder. Without it, there is no "Choose folder" button.
   */
  onBrowseFolder?: (path: string) => void;
  onSave: (input: BackupDestinationInput) => void;
  onValidate: () => void;
  onRetry?: () => void;
}

const LEVEL_VIEW: Record<BackupLevel, { icon: LucideIcon; pill: string }> = {
  ok: { icon: CircleCheckIcon, pill: 'bg-success/12 text-success' },
  warning: { icon: TriangleAlertIcon, pill: 'bg-warning/15 text-foreground' },
  error: { icon: CircleAlertIcon, pill: 'bg-destructive/12 text-destructive' },
};

const CODE_MARK = { code: (children: ReactNode) => <code className="font-mono text-xs">{children}</code> };

function LevelPill({ level }: { level: BackupLevel }) {
  const { icon: Icon, pill } = LEVEL_VIEW[level];
  return (
    <span data-slot="backup-level" data-level={level} className={cn('inline-flex h-6 items-center gap-1.5 self-start rounded-sm px-2 text-sm font-bold', pill)}>
      <Icon aria-hidden className="size-4" />
      {BACKUP_LEVEL_LABEL[level]}
    </span>
  );
}

function RunDetails({ run, now }: { run: BackupRun; now: string }) {
  const at = run.finishedAt ?? run.startedAt;
  const status = run.status === 'failed' ? m.backup.runFailed : run.status === 'running' ? m.backup.runRunning : m.backup.runCompleted;
  const destination = BACKUP_DESTINATION_LABEL[run.destinationKind];
  return (
    <div className="flex flex-col gap-0.5 text-sm">
      {run.status === 'running' ? (
        <p className="text-foreground">
          <RichMessage
            text={m.backup.runRunningSince}
            marks={{ when: () => <time dateTime={run.startedAt}>{formatDateTime(run.startedAt)}</time> }}
          />
        </p>
      ) : (
        <p className="text-foreground">
          <RichMessage
            text={m.backup.runWhenAgo}
            marks={{
              when: () => <time dateTime={at}>{formatDateTime(at)}</time>,
              ago: () => formatRelativeTimeLong(at, now),
              muted: (children) => <span className="text-muted-foreground">{children}</span>,
            }}
          />
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        {run.sizeBytes === null
          ? m.backup.runSummaryNoSize({ status, destination })
          : m.backup.runSummary({ status, size: formatBytes(run.sizeBytes), destination })}
      </p>
      {run.status === 'failed' && run.errorCode !== null ? <p className="text-xs text-destructive">{backupErrorText(run.errorCode)}</p> : null}
    </div>
  );
}

function StatusItem({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-xs font-semibold text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function StatusSection({ backup, now }: { backup: BackupOverview; now: string }) {
  const { evaluation, lastBackup, lastRestoreDrill, serviceActive } = backup;
  return (
    <Section title={m.backup.statusTitle}>
      <div className="flex flex-col gap-4 rounded-lg border border-border bg-card p-4">
        <div className="flex flex-col gap-2">
          <LevelPill level={evaluation.level} />
          {evaluation.reasons.length > 0 ? (
            <ul aria-label={m.backup.statusReasonsLabel} className="flex list-disc flex-col gap-0.5 pl-5 text-sm text-foreground marker:text-muted-foreground">
              {evaluation.reasons.map((reason) => (
                <li key={reason}>{BACKUP_REASON_TEXT[reason]}</li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">{m.backup.statusUpToDate}</p>
          )}
        </div>
        <dl className="grid gap-4 border-t border-border pt-4 sm:grid-cols-2">
          <StatusItem label={m.backup.statusLastBackup}>
            {lastBackup ? <RunDetails run={lastBackup} now={now} /> : <p className="text-sm text-muted-foreground">{m.backup.neverBackup}</p>}
          </StatusItem>
          <StatusItem label={m.backup.statusLastRestore}>
            {lastRestoreDrill ? <RunDetails run={lastRestoreDrill} now={now} /> : <p className="text-sm text-muted-foreground">{m.backup.neverRestore}</p>}
          </StatusItem>
          <StatusItem label={m.backup.statusService}>
            <p className={cn('flex items-center gap-1.5 text-sm font-semibold', serviceActive ? 'text-foreground' : 'text-destructive')}>
              <span aria-hidden className={cn('size-2 rounded-full', serviceActive ? 'bg-success' : 'bg-destructive')} />
              {serviceActive ? m.backup.serviceActive : m.backup.serviceStopped}
            </p>
            {serviceActive ? null : <p className="text-xs text-muted-foreground">{m.backup.serviceNoSignal}</p>}
          </StatusItem>
        </dl>
      </div>
    </Section>
  );
}

interface Draft {
  kind: BackupDestinationKind;
  folderPath: string;
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  forcePathStyle: boolean;
  accessKeyId: string;
  secret: string;
}

function draftOf(destination: BackupDestination): Draft {
  if (destination.kind === 'folder') {
    return { kind: 'folder', folderPath: destination.path, endpoint: '', region: '', bucket: '', prefix: '', forcePathStyle: false, accessKeyId: '', secret: '' };
  }
  const { endpoint, region, bucket, prefix, forcePathStyle, accessKeyId } = destination;
  return { kind: 's3', folderPath: '', endpoint, region, bucket, prefix, forcePathStyle, accessKeyId, secret: '' };
}

function normalizedPrefix(prefix: string): string {
  const trimmed = prefix.trim();
  return trimmed === '' || trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

function inputOf(draft: Draft): BackupDestinationInput {
  if (draft.kind === 'folder') return { kind: 'folder', path: draft.folderPath };
  return {
    kind: 's3',
    endpoint: draft.endpoint.trim(),
    region: draft.region.trim(),
    bucket: draft.bucket.trim(),
    prefix: normalizedPrefix(draft.prefix),
    forcePathStyle: draft.forcePathStyle,
    accessKeyId: draft.accessKeyId.trim(),
    secretAccessKey: draft.secret === '' ? null : draft.secret,
  };
}

const REQUIRED_FIELDS = ['endpoint', 'region', 'bucket', 'accessKeyId'] as const satisfies readonly BackupFormField[];

const REQUIRED_TEXT: Record<(typeof REQUIRED_FIELDS)[number] | 'secretAccessKey', string> = {
  endpoint: m.backup.requiredEndpoint,
  region: m.backup.requiredRegion,
  bucket: m.backup.requiredBucket,
  accessKeyId: m.backup.requiredAccessKeyId,
  secretAccessKey: m.backup.requiredSecret,
};

function missingFields(draft: Draft, hasSecret: boolean): Partial<Record<BackupFormField, string>> {
  if (draft.kind === 'folder') return {};
  const missing: Partial<Record<BackupFormField, string>> = {};
  for (const field of REQUIRED_FIELDS) if (draft[field].trim() === '') missing[field] = REQUIRED_TEXT[field];
  if (!hasSecret && draft.secret === '') missing.secretAccessKey = REQUIRED_TEXT.secretAccessKey;
  return missing;
}

function sameAsSaved(draft: Draft, destination: BackupDestination): boolean {
  const saved = draftOf(destination);
  return (
    draft.secret === '' &&
    draft.kind === saved.kind &&
    draft.folderPath === saved.folderPath &&
    draft.endpoint === saved.endpoint &&
    draft.region === saved.region &&
    draft.bucket === saved.bucket &&
    draft.prefix === saved.prefix &&
    draft.forcePathStyle === saved.forcePathStyle &&
    draft.accessKeyId === saved.accessKeyId
  );
}

interface DestinationDraft {
  draft: Draft;
  touched: boolean;
  dirty: boolean;
  change: (patch: Partial<Draft>) => void;
  submit: (onSave: (input: BackupDestinationInput) => void) => void;
}

function useDestinationDraft(destination: BackupDestination): DestinationDraft {
  const [draft, setDraft] = useState<Draft>(() => draftOf(destination));
  const [touched, setTouched] = useState(false);
  const [seen, setSeen] = useState(JSON.stringify(destination));
  const signature = JSON.stringify(destination);
  if (signature !== seen) {
    setSeen(signature);
    setDraft(draftOf(destination));
    setTouched(false);
  }
  const hasSecret = destination.kind === 's3' && destination.hasSecret;
  return {
    draft,
    touched,
    dirty: !sameAsSaved(draft, destination),
    change: (patch) => {
      setDraft((current) => ({ ...current, ...patch }));
    },
    submit: (onSave) => {
      setTouched(true);
      if (Object.keys(missingFields(draft, hasSecret)).length > 0) return;
      onSave(inputOf(draft));
    },
  };
}

function FolderChoice({ path, rootLabel, onChoose }: { path: string; rootLabel: string | null; onChoose: (() => void) | undefined }) {
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-xs font-semibold text-muted-foreground">{m.backup.chosenFolder}</p>
          <p data-slot="backup-folder" className="font-mono text-sm wrap-anywhere text-foreground">
            {backupFolderLabel(rootLabel, path)}
          </p>
          {path === '' && rootLabel !== null ? <p className="font-mono text-xs wrap-anywhere text-muted-foreground">{rootLabel}</p> : null}
        </div>
        {onChoose ? (
          <Button type="button" variant="outline" onClick={onChoose}>
            {m.backup.chooseFolder}
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-pretty text-muted-foreground">{m.backup.folderMoveNote}</p>
    </div>
  );
}

function DestinationSection({
  destination,
  form,
  saving,
  saveError,
  fieldErrors,
  folderBrowser,
  onBrowseFolder,
  onSave,
}: {
  destination: BackupDestination;
  form: DestinationDraft;
  saving: boolean;
  saveError: string | null;
  fieldErrors: Partial<Record<BackupFormField, string>>;
  folderBrowser: FolderBrowserState;
  onBrowseFolder: ((path: string) => void) | undefined;
  onSave: (input: BackupDestinationInput) => void;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const { draft, touched, dirty, change } = form;
  const rootLabel = destination.kind === 'folder' ? destination.rootLabel : null;
  const rootMounted = destination.kind !== 'folder' || destination.rootLabel !== null;
  const hasSecret = destination.kind === 's3' && destination.hasSecret;
  const localErrors = touched ? missingFields(draft, hasSecret) : {};
  const errorOf = (field: BackupFormField): string | undefined => localErrors[field] ?? fieldErrors[field];

  return (
    <Section title={m.backup.destinationTitle}>
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          form.submit(onSave);
        }}
      >
        {saveError ? (
          <Callout tone="error" title={m.backup.destinationSaveFailedTitle}>
            {saveError}
          </Callout>
        ) : null}
        <RadioGroup
          aria-label={m.backup.destinationAria}
          value={draft.kind}
          onValueChange={(value) => {
            if (value === 'folder' || value === 's3') change({ kind: value });
          }}
          className="sm:grid-cols-2"
        >
          <RadioCard
            value="folder"
            title={BACKUP_DESTINATION_LABEL.folder}
            description={m.backup.destinationFolderDescription}
            icon={<FolderIcon className="size-4" />}
          />
          <RadioCard value="s3" title={BACKUP_DESTINATION_LABEL.s3} description={m.backup.destinationS3Description} icon={<HardDriveIcon className="size-4" />} />
        </RadioGroup>

        {draft.kind === 'folder' ? (
          rootMounted ? (
            <FolderChoice
              path={draft.folderPath}
              rootLabel={rootLabel}
              onChoose={
                onBrowseFolder
                  ? () => {
                      setPickerOpen(true);
                      onBrowseFolder(draft.folderPath);
                    }
                  : undefined
              }
            />
          ) : (
            <Callout tone="info" title={m.backup.folderNotMountedTitle}>
              <RichMessage text={m.backup.folderNotMountedText} marks={CODE_MARK} />
            </Callout>
          )
        ) : (
          <div className="flex flex-col gap-4">
            <FormField label={m.backup.labelEndpoint} help={m.backup.helpEndpoint} error={errorOf('endpoint')}>
              <Input
                value={draft.endpoint}
                inputMode="url"
                autoComplete="off"
                placeholder={m.backup.placeholderEndpoint}
                onChange={(event) => {
                  change({ endpoint: event.target.value });
                }}
              />
            </FormField>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label={m.backup.labelRegion} error={errorOf('region')}>
                <Input
                  value={draft.region}
                  autoComplete="off"
                  placeholder={m.backup.placeholderRegion}
                  onChange={(event) => {
                    change({ region: event.target.value });
                  }}
                />
              </FormField>
              <FormField label={m.backup.labelBucket} error={errorOf('bucket')}>
                <Input
                  value={draft.bucket}
                  autoComplete="off"
                  placeholder={m.backup.placeholderBucket}
                  onChange={(event) => {
                    change({ bucket: event.target.value });
                  }}
                />
              </FormField>
            </div>
            <FormField label={m.backup.labelPrefix} help={m.backup.helpPrefix} error={errorOf('prefix')}>
              <Input
                value={draft.prefix}
                autoComplete="off"
                placeholder={m.backup.placeholderPrefix}
                onChange={(event) => {
                  change({ prefix: event.target.value });
                }}
              />
            </FormField>
            <div className="flex items-start gap-3">
              <Switch
                id="backup-path-style"
                checked={draft.forcePathStyle}
                onCheckedChange={(checked) => {
                  change({ forcePathStyle: checked });
                }}
              />
              <label htmlFor="backup-path-style" className="flex cursor-pointer flex-col gap-0.5 text-sm">
                <span className="font-semibold text-foreground">{m.backup.labelPathStyle}</span>
                <span className="text-xs text-muted-foreground">{m.backup.helpPathStyle}</span>
              </label>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label={m.backup.labelAccessKeyId} error={errorOf('accessKeyId')}>
                <Input
                  value={draft.accessKeyId}
                  autoComplete="off"
                  onChange={(event) => {
                    change({ accessKeyId: event.target.value });
                  }}
                />
              </FormField>
              <FormField label={m.backup.labelSecret} help={hasSecret ? m.backup.helpSecretStored : m.backup.helpSecretWriteOnly} error={errorOf('secretAccessKey')}>
                <Input
                  type="password"
                  value={draft.secret}
                  autoComplete="off"
                  placeholder={hasSecret ? m.backup.placeholderKeepSecret : ''}
                  onChange={(event) => {
                    change({ secret: event.target.value });
                  }}
                />
              </FormField>
            </div>
          </div>
        )}

        <div className="flex items-center gap-3">
          <Button type="submit" loading={saving}>
            {m.common.save}
          </Button>
          {dirty ? <p className="text-xs text-muted-foreground">{m.backup.unsavedChanges}</p> : null}
        </div>
      </form>
      <FolderPicker
        open={pickerOpen && rootMounted}
        onOpenChange={setPickerOpen}
        rootLabel={rootLabel}
        browser={folderBrowser}
        onBrowse={(path) => {
          onBrowseFolder?.(path);
        }}
        onChoose={(path) => {
          setPickerOpen(false);
          onSave({ kind: 'folder', path });
        }}
      />
    </Section>
  );
}

function ValidationSection({
  backup,
  dirty,
  requesting,
  error,
  onValidate,
}: {
  backup: BackupOverview;
  dirty: boolean;
  requesting: boolean;
  error: string | null;
  onValidate: () => void;
}) {
  const { validation } = backup;
  const pending = validation.status === 'pending';
  return (
    <Section title={m.backup.validationTitle}>
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">{m.backup.validationIntro}</p>
        {error ? (
          <Callout tone="error" title={m.backup.validationNotRequestedTitle}>
            {error}
          </Callout>
        ) : null}
        {validation.status === 'failed' ? (
          <Callout tone="error" title={m.backup.validationFailedTitle}>
            {backupValidationText(validation)}
          </Callout>
        ) : null}
        {validation.status === 'ok' ? (
          <Callout tone="success" title={m.backup.validationOkTitle}>
            {validation.validatedAt === null ? backupValidationText(validation) : m.backup.validatedOn({ date: formatDateTime(validation.validatedAt) })}
          </Callout>
        ) : null}
        {validation.status === 'never' ? <p className="text-sm text-foreground">{backupValidationText(validation)}</p> : null}
        {pending ? (
          <p role="status" className="text-sm font-semibold text-foreground">
            {backupValidationText(validation)}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" loading={requesting || pending} disabled={dirty} onClick={onValidate}>
            {pending ? m.backup.validating : m.backup.validate}
          </Button>
          {dirty ? <p className="text-xs text-muted-foreground">{m.backup.saveBeforeValidate}</p> : null}
        </div>
      </div>
    </Section>
  );
}

export function BackupSettingsScreen({
  state,
  backup,
  now,
  saving = false,
  saveError = null,
  fieldErrors = {},
  requestingValidation = false,
  validationError = null,
  folderBrowser = { status: 'idle' },
  onBrowseFolder,
  onSave,
  onValidate,
  onRetry,
}: BackupSettingsScreenProps) {
  return (
    <SettingsLayout section="backup" description={m.backup.description} busy={state === 'loading'}>
      {state === 'loading' ? (
        <div aria-busy className="flex flex-col gap-4">
          <Skeleton className="h-6 w-24" />
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-6 w-24" />
          <Skeleton className="h-48 w-full" />
          <span className="sr-only">{m.backup.loadingStatus}</span>
        </div>
      ) : null}

      {state === 'error' || (state === 'ready' && backup === null) ? (
        <EmptyState
          kind="error"
          title={m.backup.errorTitle}
          description={m.backup.errorDescription}
          action={
            onRetry ? (
              <Button variant="outline" onClick={onRetry}>
                {m.common.tryAgain}
              </Button>
            ) : null
          }
        />
      ) : null}

      {state === 'ready' && backup !== null ? (
        <ReadyContent
          backup={backup}
          now={now}
          saving={saving}
          saveError={saveError}
          fieldErrors={fieldErrors}
          requestingValidation={requestingValidation}
          validationError={validationError}
          folderBrowser={folderBrowser}
          onBrowseFolder={onBrowseFolder}
          onSave={onSave}
          onValidate={onValidate}
        />
      ) : null}
    </SettingsLayout>
  );
}

function ReadyContent({
  backup,
  now,
  saving,
  saveError,
  fieldErrors,
  requestingValidation,
  validationError,
  folderBrowser,
  onBrowseFolder,
  onSave,
  onValidate,
}: Required<Omit<BackupSettingsScreenProps, 'state' | 'backup' | 'onRetry' | 'onBrowseFolder'>> & {
  backup: BackupOverview;
  onBrowseFolder: ((path: string) => void) | undefined;
}) {
  const form = useDestinationDraft(backup.destination);
  return (
    <>
      <StatusSection backup={backup} now={now} />
      <DestinationSection
        destination={backup.destination}
        form={form}
        saving={saving}
        saveError={saveError}
        fieldErrors={fieldErrors}
        folderBrowser={folderBrowser}
        onBrowseFolder={onBrowseFolder}
        onSave={onSave}
      />
      <ValidationSection backup={backup} dirty={form.dirty} requesting={requestingValidation} error={validationError} onValidate={onValidate} />
    </>
  );
}
