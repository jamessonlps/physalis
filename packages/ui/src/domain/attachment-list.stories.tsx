import type { Attachment } from '#lib/domain';
import { NOW } from '#fixtures/tasks';
import {
  attachmentCsv,
  attachmentFailed,
  attachmentImage,
  attachmentPdf,
  attachmentUploading,
  attachmentZip,
  sampleAttachments,
} from '#fixtures/workspace';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { AttachmentList } from './attachment-list';

const meta = {
  title: 'Domain/AttachmentList',
  component: AttachmentList,
  args: {
    attachments: sampleAttachments,
    now: NOW,
    onRemove: logAction('onRemove'),
    onRetry: logAction('onRetry'),
  },
  decorators: [
    (Story) => (
      <div className="max-w-panel">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AttachmentList>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Uploading: Story = { args: { attachments: [attachmentUploading, attachmentImage] } };

export const UploadFailed: Story = {
  name: 'Upload failure',
  args: { attachments: [attachmentFailed, attachmentCsv] },
};

export const ImagePreview: Story = {
  name: 'Image preview',
  args: { attachments: [attachmentImage], defaultPreviewId: attachmentImage.id },
};

export const PdfInOtherTab: Story = {
  name: 'PDF in another tab',
  args: { attachments: [attachmentPdf] },
};

const withDownload = (attachment: Attachment): Attachment => ({ ...attachment, downloadUrl: `/files/${attachment.id}/content` });

export const ComDownload: Story = {
  name: 'Com download',
  args: { attachments: [attachmentImage, attachmentPdf, attachmentCsv, attachmentZip].map(withDownload) },
};

export const ReadOnly: Story = {
  name: 'Read only',
  args: { attachments: [attachmentPdf, attachmentZip] },
  render: (args) => <AttachmentList attachments={args.attachments} now={args.now} />,
};
