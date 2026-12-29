import { Button } from '#components/button';
import { EmptyState } from '#domain/empty-state';

import type { Meta, StoryObj } from '../storybook/csf';
import { StandalonePage } from './standalone-page';

const meta = {
  title: 'Patterns/StandalonePage',
  component: StandalonePage,
  parameters: { layout: 'fullscreen' },
  args: {
    children: (
      <EmptyState
        kind="degraded"
        title="A state of the whole app"
        description="When the app frame can't appear: unexpected error, server down, or expired session."
        action={<Button>Try again</Button>}
      />
    ),
  },
} satisfies Meta<typeof StandalonePage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };
