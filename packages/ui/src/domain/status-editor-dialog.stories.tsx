import { backendStatusItems, useStatusEditorDemo, videoStatusItems } from '#fixtures/statuses';
import type { ListStatusItem, StatusEditorOptions } from '#lib/statuses';

import { MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { StatusEditorDialog, type StatusEditorDialogProps } from './status-editor-dialog';

function Demo({
  initial,
  extra,
  ...props
}: Omit<StatusEditorDialogProps, 'editor'> & { initial: ListStatusItem[]; extra?: Partial<StatusEditorOptions> }) {
  const editor = useStatusEditorDemo(initial, extra);
  return <StatusEditorDialog {...props} editor={editor} />;
}

const meta = {
  title: 'Domain/StatusEditorDialog',
  component: Demo,
  parameters: { layout: 'fullscreen' },
  args: { open: true, onOpenChange: logAction('onOpenChange'), initial: backendStatusItems },
} satisfies Meta<typeof Demo>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const VideoContent: Story = { name: 'Video content', args: { initial: videoStatusItems } };

export const WithError: Story = {
  name: 'With error',
  args: {
    initial: videoStatusItems,
    extra: { error: 'The server rejected the change. Nothing was changed. Try again; if it keeps happening, reload the page.' },
  },
};

export const ApplyTemplate: Story = {
  name: 'Apply template',
  args: { initial: videoStatusItems, defaultView: 'replace', defaultSource: { kind: 'template', templateId: 'default' } },
};

export const CopyFromOtherList: Story = {
  name: 'Copy from another list',
  args: { initial: backendStatusItems, defaultView: 'replace', defaultSource: { kind: 'list', listId: 'l-channel' } },
};

export const Recording: Story = { args: { extra: { busy: true } } };

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'], args: { initial: videoStatusItems } };
