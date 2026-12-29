import type { Meta, StoryObj } from '../storybook/csf';
import { Progress } from './progress';

const meta = {
  title: 'Primitives/Progress',
  component: Progress,
  args: { value: 9, max: 40, 'aria-label': 'Tasks: 9 of 40' },
  decorators: [
    (Story) => (
      <div className="max-w-xs">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Progress>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Agent: Story = { args: { tone: 'agent' } };

export const Tons: Story = {
  render: () => (
    <div className="flex flex-col gap-4">
      {(
        [
          ['Create tasks', 9, 40, 'agent'],
          ['Create lists', 3, 4, 'warning'],
          ['Create folders', 2, 2, 'danger'],
          ['Loading tasks', 50, 132, 'default'],
        ] as const
      ).map(([label, value, max, tone]) => (
        <div key={label} className="flex flex-col gap-1">
          <div className="flex justify-between text-xs">
            <span className="text-muted-foreground">{label}</span>
            <span className="font-semibold tabular-nums">
              {value}/{max}
            </span>
          </div>
          <Progress value={value} max={max} tone={tone} aria-label={`${label}: ${String(value)} of ${String(max)}`} />
        </div>
      ))}
    </div>
  ),
};
