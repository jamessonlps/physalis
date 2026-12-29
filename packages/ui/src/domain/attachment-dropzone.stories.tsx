import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { AttachmentDropzone } from './attachment-dropzone';

const meta = {
  title: 'Domain/AttachmentDropzone',
  component: AttachmentDropzone,
  args: { onFiles: logAction('onFiles') },
  decorators: [
    (Story) => (
      <div className="max-w-panel">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AttachmentDropzone>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Compact: Story = { args: { compact: true } };

export const FileRejected: Story = {
  name: 'File refused',
  args: { defaultProblems: ['session-recording.mov is larger than 25 MB.', 'empty.txt is empty.'] },
};

export const Disabled: Story = { args: { disabled: true } };
