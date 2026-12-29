import { useState } from 'react';

import { chatProviders, chatSelection } from '#fixtures/chat';
import type { ChatSelection } from '#lib/chat';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ModelPicker, type ModelPickerProps } from './model-picker';

function Live(props: ModelPickerProps) {
  const [value, setValue] = useState<ChatSelection>(props.value);
  return (
    <div className="flex h-dvh items-end justify-end p-3">
      <ModelPicker
        {...props}
        value={value}
        onChange={(next) => {
          setValue(next);
          props.onChange(next);
        }}
      />
    </div>
  );
}

const meta = {
  title: 'Domain/ModelPicker',
  component: ModelPicker,
  args: { providers: chatProviders, value: chatSelection, onChange: logAction('onChange') },
  render: (args) => <Live {...args} />,
} satisfies Meta<typeof ModelPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};

export const Open: Story = { args: { defaultOpen: true } };

export const LocalModel: Story = {
  name: 'Local model chosen',
  args: { value: { providerId: 'ollama', modelId: 'llama3.1' } },
};

export const NoModel: Story = {
  name: 'Choice that no longer exists',
  args: { value: { providerId: 'anthropic', modelId: 'removed' } },
};

export const Disabled: Story = { args: { disabled: true } };
