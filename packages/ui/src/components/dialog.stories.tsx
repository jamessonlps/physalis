import type { Meta, StoryObj } from '../storybook/csf';
import { Button } from './button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from './dialog';

const meta = {
  title: 'Primitives/Dialog',
  component: Dialog,
} satisfies Meta<typeof Dialog>;

export default meta;
type Story = StoryObj<typeof meta>;

function EndSessionContent({ busy = false }: { busy?: boolean }) {
  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>End the Claude Code session?</DialogTitle>
        <DialogDescription>
          The agent loses write permission immediately. What it has already created stays in place and can be undone
          later.
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="ghost">Continue session</Button>
        </DialogClose>
        <Button variant="destructive" loading={busy}>
          End session
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

export const Default: Story = {
  name: 'Default',
  render: (args) => (
    <Dialog {...args}>
      <DialogTrigger asChild>
        <Button variant="destructive">End</Button>
      </DialogTrigger>
      <EndSessionContent />
    </Dialog>
  ),
};

export const Open: Story = {
  args: { defaultOpen: true },
  render: (args) => (
    <Dialog {...args}>
      <DialogTrigger asChild>
        <Button variant="destructive">End</Button>
      </DialogTrigger>
      <EndSessionContent />
    </Dialog>
  ),
};

export const Loading: Story = {
  args: { defaultOpen: true },
  render: (args) => (
    <Dialog {...args}>
      <EndSessionContent busy />
    </Dialog>
  ),
};
