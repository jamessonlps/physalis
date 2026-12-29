import { BACKUP_ROOT_LABEL, NESTED_LISTING } from '#fixtures/backup';
import { NOW } from '#fixtures/tasks';
import { WIDE_STORY } from '#fixtures/viewports';
import type { BackupOverview, BackupRun } from '#lib/backup';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { BackupSettingsScreen } from './backup-settings-screen';

const OK_BACKUP: BackupRun = {
  status: 'ok',
  startedAt: '2026-10-27T09:00:00-03:00',
  finishedAt: '2026-10-27T09:03:00-03:00',
  sizeBytes: 48_300_000,
  destinationKind: 'folder',
  errorCode: null,
};

const OK_DRILL: BackupRun = {
  status: 'ok',
  startedAt: '2026-10-20T09:10:00-03:00',
  finishedAt: '2026-10-20T09:18:00-03:00',
  sizeBytes: 47_900_000,
  destinationKind: 'folder',
  errorCode: null,
};

const FOLDER_OK: BackupOverview = {
  evaluation: { level: 'ok', reasons: [] },
  lastBackup: OK_BACKUP,
  lastRestoreDrill: OK_DRILL,
  destination: { kind: 'folder', path: '', rootLabel: BACKUP_ROOT_LABEL },
  validation: { status: 'ok', requestedAt: '2026-10-20T08:59:00-03:00', validatedAt: '2026-10-20T09:00:00-03:00', errorCode: null },
  serviceActive: true,
};

const S3_FIELDS = {
  kind: 's3',
  endpoint: 'https://s3.us-west-004.example.com',
  region: 'us-west-004',
  bucket: 'physalis-backups',
  prefix: 'physalis/',
  forcePathStyle: false,
  accessKeyId: '004a1b2c3d4e5f6',
  hasSecret: true,
} as const;

const meta = {
  title: 'Screens/Backup settings',
  component: BackupSettingsScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    state: 'ready',
    backup: FOLDER_OK,
    now: NOW,
    onBrowseFolder: logAction('onBrowseFolder'),
    onSave: logAction('onSave'),
    onValidate: logAction('onValidate'),
    onRetry: logAction('onRetry'),
  },
  decorators: [
    (Story) => (
      <AppFrame section="settings">
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof BackupSettingsScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const AllGood: Story = { name: 'All good' };

export const FolderChosen: Story = {
  name: 'Chosen folder',
  args: {
    backup: { ...FOLDER_OK, destination: { kind: 'folder', path: 'Google Drive/Physalis', rootLabel: BACKUP_ROOT_LABEL } },
    folderBrowser: { status: 'ready', listing: NESTED_LISTING },
  },
};

export const NoMountedRoot: Story = {
  name: 'No root mounted',
  args: { backup: { ...FOLDER_OK, destination: { kind: 'folder', path: '', rootLabel: null } } },
};

export const NeverBackedUp: Story = {
  name: 'Never backed up',
  args: {
    backup: {
      evaluation: { level: 'warning', reasons: ['no_backup_yet', 'no_restore_drill_yet', 'destination_not_validated'] },
      lastBackup: null,
      lastRestoreDrill: null,
      destination: { kind: 'folder', path: '', rootLabel: BACKUP_ROOT_LABEL },
      validation: { status: 'never', requestedAt: null, validatedAt: null, errorCode: null },
      serviceActive: true,
    },
  },
};

export const Restore20Days: Story = {
  name: 'Restore 20 days ago',
  args: {
    backup: {
      ...FOLDER_OK,
      lastRestoreDrill: { ...OK_DRILL, startedAt: '2026-10-07T14:10:00-03:00', finishedAt: '2026-10-07T14:18:00-03:00' },
    },
  },
};

export const BackupOverdue: Story = {
  name: 'Backup overdue',
  args: {
    backup: {
      ...FOLDER_OK,
      evaluation: { level: 'warning', reasons: ['backup_overdue'] },
      lastBackup: { ...OK_BACKUP, startedAt: '2026-10-25T09:00:00-03:00', finishedAt: '2026-10-25T09:03:00-03:00' },
    },
  },
};

export const LastAttemptFailed: Story = {
  name: 'Last attempt failed',
  args: {
    backup: {
      ...FOLDER_OK,
      evaluation: { level: 'error', reasons: ['last_backup_failed'] },
      lastBackup: {
        status: 'failed',
        startedAt: '2026-10-27T09:00:00-03:00',
        finishedAt: '2026-10-27T09:01:00-03:00',
        sizeBytes: null,
        destinationKind: 'folder',
        errorCode: 'folder_unavailable',
      },
    },
  },
};

export const ServiceStopped: Story = {
  name: 'Service stopped',
  args: {
    backup: {
      ...FOLDER_OK,
      evaluation: { level: 'warning', reasons: ['service_stopped'] },
      serviceActive: false,
    },
  },
};

export const S3Target: Story = {
  name: 'S3 destination',
  args: {
    backup: {
      ...FOLDER_OK,
      lastBackup: { ...OK_BACKUP, destinationKind: 's3' },
      destination: S3_FIELDS,
    },
  },
};

export const Validating: Story = {
  name: 'Validating',
  args: {
    backup: {
      ...FOLDER_OK,
      evaluation: { level: 'warning', reasons: ['destination_not_validated'] },
      destination: S3_FIELDS,
      validation: { status: 'pending', requestedAt: '2026-10-27T14:29:00-03:00', validatedAt: null, errorCode: null },
    },
  },
};

export const ValidationFailed: Story = {
  name: 'Validation failed',
  args: {
    backup: {
      ...FOLDER_OK,
      evaluation: { level: 'warning', reasons: ['destination_not_validated'] },
      destination: S3_FIELDS,
      validation: { status: 'failed', requestedAt: '2026-10-27T14:28:00-03:00', validatedAt: null, errorCode: 'access_denied' },
    },
  },
};

export const SaveFailed: Story = {
  name: 'Error saving',
  args: {
    backup: { ...FOLDER_OK, destination: S3_FIELDS },
    saveError: "The backup service isn't available. Nothing was saved. Check that it's running and try again.",
    fieldErrors: { secretAccessKey: 'Enter the secret again: the saved one only works for the same endpoint, bucket, and key.' },
  },
};

export const Loading: Story = { args: { state: 'loading', backup: null } };

export const Invalid: Story = { args: { state: 'error', backup: null } };

export const FolderOnWide: Story = {
  name: 'Chosen folder on a wide screen',
  ...WIDE_STORY,
  args: { backup: { ...FOLDER_OK, destination: { kind: 'folder', path: 'Google Drive/Physalis', rootLabel: BACKUP_ROOT_LABEL } } },
};

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'], args: { backup: { ...FOLDER_OK, destination: S3_FIELDS } } };

export const FolderOnMobile: Story = {
  name: 'Folder on mobile',
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  args: { backup: { ...FOLDER_OK, destination: { kind: 'folder', path: 'Google Drive/Physalis', rootLabel: BACKUP_ROOT_LABEL } } },
};
