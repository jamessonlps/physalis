import { Button } from '#components/button';

import { MOBILE_GLOBALS } from '../storybook/app-frame';
import type { Meta, StoryObj } from '../storybook/csf';
import { AuthLayout } from './auth-layout';

const meta = {
  title: 'Patterns/AuthLayout',
  component: AuthLayout,
  parameters: { layout: 'fullscreen' },
  args: {
    title: 'Sign in to Physalis',
    description: 'The frame of Sign in and First-time setup.',
    footer: 'A supporting line, like the link to another screen.',
    children: (
      <div className="flex flex-col gap-3">
        <div className="rounded-md border border-dashed border-input px-3 py-6 text-center text-sm text-muted-foreground">
          Form
        </div>
        <Button className="w-full">Main action</Button>
      </div>
    ),
  },
} satisfies Meta<typeof AuthLayout>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Largo: Story = { args: { width: 'md' } };

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };
