import { useEffect } from 'react';

import type { Meta, StoryObj } from '../storybook/csf';
import { Button } from './button';
import { Toaster, toast } from './toast';

const meta = {
  title: 'Primitives/Toast',
  component: Toaster,
  decorators: [
    (Story) => (
      <div className="min-h-64">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Toaster>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  name: 'Default',
  render: (args) => (
    <>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          onClick={() => {
            toast('Ref copied', { description: 'TASK-118 is on the clipboard.' });
          }}
        >
          Neutral
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            toast.success('Import undone', { description: '4 items went back to the previous state.' });
          }}
        >
          Success
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            toast.warning('Quota almost used up', { description: 'Claude Code used 36 of 40 tasks.' });
          }}
        >
          Warning
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            toast.error('Change not saved', {
              description: 'The task changed while you were editing.',
              action: { label: 'Ver', onClick: () => undefined },
            });
          }}
        >
          Error
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            toast.loading('Ending session');
          }}
        >
          Loading
        </Button>
      </div>
      <Toaster {...args} />
    </>
  ),
};

function ShowSamples() {
  useEffect(() => {
    toast.success('Period closed', { description: 'Claude Code created 14 tasks.', duration: Infinity });
    toast('Ref copied', { description: 'TASK-118 is on the clipboard.', duration: Infinity });
  }, []);
  return null;
}

export const Visible: Story = {
  name: 'Visible',
  render: (args) => (
    <>
      <ShowSamples />
      <Toaster {...args} position="top-left" expand />
    </>
  ),
};
