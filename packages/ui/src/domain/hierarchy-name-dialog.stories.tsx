import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { HierarchyNameDialog } from './hierarchy-name-dialog';

const meta = {
  title: 'Domain/HierarchyNameDialog',
  component: HierarchyNameDialog,
  args: {
    request: { mode: 'create', kind: 'list', parentName: 'v0.0' },
    onOpenChange: logAction('onOpenChange'),
    onSubmit: logAction('onSubmit'),
  },
} satisfies Meta<typeof HierarchyNameDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const NewList: Story = { name: 'New list' };

export const NewSpace: Story = { name: 'New space', args: { request: { mode: 'create', kind: 'space', parentName: null } } };

export const Rename: Story = { args: { request: { mode: 'rename', kind: 'folder', currentName: 'Research' } } };
