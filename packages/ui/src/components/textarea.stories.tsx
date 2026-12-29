import type { Meta, StoryObj } from '../storybook/csf';
import { Textarea } from './textarea';

const meta = {
  title: 'Primitives/Textarea',
  component: Textarea,
  args: { placeholder: 'Describe the task in Markdown' },
  decorators: [
    (Story) => (
      <div className="max-w-lg">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Textarea>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Filled: Story = {
  args: {
    defaultValue:
      'Every relational update states the **expected revision**.\n\n- A diverging revision returns a conflict\n- Never overwrites',
  },
};

export const Invalid: Story = { args: { 'aria-invalid': true, defaultValue: '' } };

export const Disabled: Story = { args: { disabled: true, defaultValue: 'Description locked during the import.' } };
