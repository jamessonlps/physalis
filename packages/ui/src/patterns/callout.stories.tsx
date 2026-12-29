import { Button } from '#components/button';
import { SEARCH_DEGRADED_BODY } from '#lib/search';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { Callout } from './callout';

const meta = {
  title: 'Patterns/Callout',
  component: Callout,
  decorators: [
    (Story) => (
      <div className="max-w-2xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Callout>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Information: Story = {
  name: 'Information',
  args: {
    tone: 'info',
    children: 'Codex only creates inside Physalis › Research while the session is active.',
  },
};

export const Success: Story = {
  args: {
    tone: 'success',
    title: 'Backup restored',
    children: 'The test restore finished at 3:12 AM and checked 1,284 items.',
  },
};

export const Warning: Story = {
  args: {
    tone: 'warning',
    children: SEARCH_DEGRADED_BODY,
  },
};

export const Invalid: Story = {
  args: {
    tone: 'error',
    title: 'The session expired',
    children: "Claude Code can't write anymore. Authorize a new session to continue the import.",
  },
};

export const WithActions: Story = {
  name: 'With actions (revision conflict)',
  args: {
    tone: 'warning',
    role: 'alert',
    title: 'This task changed while you were editing',
    children: "Claude Code (agent) changed the status at 2:26 PM. Your change to the priority wasn't saved.",
    actions: (
      <>
        <Button size="sm" onClick={logAction('reapply')}>
          Apply my change on top
        </Button>
        <Button size="sm" variant="outline" onClick={logAction('keep-theirs')}>
          Keep current version
        </Button>
      </>
    ),
  },
};
