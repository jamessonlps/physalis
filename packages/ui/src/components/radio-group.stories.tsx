import { MonitorIcon, MoonIcon, SunIcon } from 'lucide-react';

import type { Meta, StoryObj } from '../storybook/csf';
import { Label } from './label';
import { RadioCard, RadioGroup, RadioGroupItem } from './radio-group';

const meta = {
  title: 'Primitives/RadioGroup',
  component: RadioGroup,
  args: { defaultValue: '1h', 'aria-label': 'Expiration' },
} satisfies Meta<typeof RadioGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

const DURATIONS = [
  { value: '15m', label: '15 min' },
  { value: '1h', label: '1 h' },
  { value: '4h', label: '4 h' },
];

function renderDurations(args: Story['args']) {
  return (
    <RadioGroup {...args}>
      {DURATIONS.map((duration) => (
        <div key={duration.value} className="flex items-center gap-2">
          <RadioGroupItem id={`expiration-${duration.value}`} value={duration.value} />
          <Label htmlFor={`expiration-${duration.value}`} className="text-sm text-foreground">
            {duration.label}
          </Label>
        </div>
      ))}
    </RadioGroup>
  );
}

export const Default: Story = { name: 'Default', render: renderDurations };

export const Cards: Story = {
  name: 'Cards',
  args: { defaultValue: 'system', 'aria-label': 'Theme' },
  render: (args) => (
    <RadioGroup {...args} className="max-w-2xl sm:grid-cols-3">
      <RadioCard value="light" icon={<SunIcon className="size-4" />} title="Light" description="Almost white paper." />
      <RadioCard value="dark" icon={<MoonIcon className="size-4" />} title="Dark" description="Paper at night." />
      <RadioCard
        value="system"
        icon={<MonitorIcon className="size-4" />}
        title="Match system"
        description="Follows the computer's light or dark."
      />
    </RadioGroup>
  ),
};

export const Disabled: Story = { args: { disabled: true }, render: renderDurations };
