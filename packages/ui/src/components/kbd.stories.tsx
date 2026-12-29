import type { Meta, StoryObj } from '../storybook/csf';
import { Kbd, KbdGroup } from './kbd';

const meta = {
  title: 'Primitives/Kbd',
  component: Kbd,
  args: { children: 'Esc' },
} satisfies Meta<typeof Kbd>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Combination: Story = {
  name: 'Combination',
  render: () => (
    <p className="flex items-center gap-2 text-sm text-muted-foreground">
      Search
      <KbdGroup>
        <Kbd>/</Kbd>
      </KbdGroup>
      or
      <KbdGroup>
        <Kbd>Ctrl</Kbd>
        <Kbd>K</Kbd>
      </KbdGroup>
    </p>
  ),
};
