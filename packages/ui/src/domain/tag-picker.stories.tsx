import { useState } from 'react';

import type { NewTagInput, Tag } from '#lib/domain';
import { sampleTags } from '#fixtures/tasks';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { TagPicker, type TagPickerProps } from './tag-picker';

function Live(props: TagPickerProps) {
  const [tags, setTags] = useState<Tag[]>(props.tags);
  const [value, setValue] = useState<string[]>(props.value);
  const { defaultOpen, defaultCreating } = props;
  return (
    <div className="flex h-96 items-start">
      <TagPicker
        tags={tags}
        value={value}
        onChange={(next) => {
          setValue(next);
          props.onChange(next);
        }}
        onCreate={(input) => {
          const tag: Tag = { id: `tag-new-${String(tags.length)}`, ...input };
          setTags([...tags, tag]);
          setValue([...value, tag.id]);
          props.onCreate?.(input);
        }}
        {...(defaultOpen === undefined ? {} : { defaultOpen })}
        {...(defaultCreating === undefined ? {} : { defaultCreating })}
      />
    </div>
  );
}

const meta = {
  title: 'Domain/TagPicker',
  component: TagPicker,
  args: {
    tags: sampleTags,
    value: ['tag-backend'],
    onChange: logAction('onChange'),
    onCreate: (input: NewTagInput) => {
      logAction('onCreate')(input);
    },
  },
  render: (args) => <Live {...args} />,
} satisfies Meta<typeof TagPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Empty: Story = { args: { value: [] } };

export const Open: Story = { args: { defaultOpen: true } };

export const CreatingTag: Story = { name: 'Creating tag', args: { defaultCreating: 'external dependency' } };

export const ReadOnly: Story = { name: 'Read-only', args: { disabled: true } };
