import { BACKUP_ROOT_LABEL, EMPTY_LISTING, MANY_LISTING, NESTED_LISTING, ROOT_LISTING } from '#fixtures/backup';

import { MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { FolderPicker } from './folder-picker';

const meta = {
  title: 'Domain/FolderPicker',
  component: FolderPicker,
  args: {
    open: true,
    onOpenChange: logAction('onOpenChange'),
    rootLabel: BACKUP_ROOT_LABEL,
    browser: { status: 'ready', listing: ROOT_LISTING },
    onBrowse: logAction('onBrowse'),
    onChoose: logAction('onChoose'),
  },
} satisfies Meta<typeof FolderPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Loading: Story = { args: { browser: { status: 'loading', path: 'Google Drive' } } };

export const WithFolders: Story = { name: 'With folders', args: { browser: { status: 'ready', listing: NESTED_LISTING } } };

export const Empty: Story = { args: { browser: { status: 'ready', listing: EMPTY_LISTING } } };

export const WithError: Story = {
  name: 'With error',
  args: {
    browser: {
      status: 'error',
      path: 'Google Drive/Physalis',
      message: 'The folder no longer exists at the root. Go back to the root and choose another, or give a new subfolder a name.',
    },
  },
};

export const ManyFolders: Story = { name: 'Many folders', args: { browser: { status: 'ready', listing: MANY_LISTING } } };

export const NewSubfolder: Story = {
  name: 'New subfolder',
  args: { browser: { status: 'ready', listing: NESTED_LISTING }, defaultNewName: 'Backups 2027' },
};

export const InvalidName: Story = {
  name: 'Invalid name',
  args: { browser: { status: 'ready', listing: NESTED_LISTING }, defaultNewName: 'a/b' },
};

export const NoKnownRoot: Story = { name: 'Without the root path', args: { rootLabel: null } };

export const Mobile: Story = {
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  args: { browser: { status: 'ready', listing: NESTED_LISTING }, defaultNewName: 'Backups 2027' },
};
