import { sampleLocalOnlySpaceIds, sampleSpacesWithLocalOnly } from '#fixtures/workspace';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { MoveStructureDialog } from './move-structure-dialog';

const meta = {
  title: 'Domain/MoveStructureDialog',
  component: MoveStructureDialog,
  args: {
    subject: { kind: 'list', id: 'l-interface', name: 'Interface' },
    spaces: sampleSpacesWithLocalOnly,
    localOnlySpaceIds: sampleLocalOnlySpaceIds,
    onOpenChange: logAction('onOpenChange'),
    onSubmit: logAction('onSubmit'),
  },
} satisfies Meta<typeof MoveStructureDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default', args: { defaultTarget: { kind: 'folder', id: 'f-home' } } };

export const PolicyWarning: Story = { name: 'Policy notice', args: { defaultTarget: { kind: 'folder', id: 'f-health' } } };

export const PolicyNotLoaded: Story = {
  name: "Policy didn't load",
  args: { localOnlyFailed: true, onRetryLocalOnly: logAction('onRetryLocalOnly') },
};
