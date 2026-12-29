import { listOptions, sampleFields } from '#fixtures/tasks';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { CustomFieldEditor } from './custom-field-editor';

const meta = {
  title: 'Domain/CustomFieldEditor',
  component: CustomFieldEditor,
  parameters: { layout: 'fullscreen' },
  args: {
    open: true,
    onOpenChange: logAction('onOpenChange'),
    field: null,
    lists: listOptions,
    otherNames: ['Client', 'Effort'],
    onSubmit: logAction('onSubmit'),
  },
} satisfies Meta<typeof CustomFieldEditor>;

export default meta;
type Story = StoryObj<typeof meta>;

export const New: Story = {};

export const EditingDropdown: Story = { name: 'Editing dropdown', args: { field: sampleFields[0] ?? null } };

export const EditingText: Story = { name: 'Editing text', args: { field: sampleFields[1] ?? null } };

export const NativeFieldWarning: Story = {
  name: 'Name repeats a native field',
  args: {
    field: { id: 'new-estimate', name: 'Estimate', type: 'number', options: [], listIds: [] },
  },
};
