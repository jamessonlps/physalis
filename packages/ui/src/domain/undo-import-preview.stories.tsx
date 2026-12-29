import { claudeCode, sampleUndoItems, sampleUndoItemsWithCleanup, sampleUndoItemsWithDocs, sampleUndoItemsWithDocText } from '#fixtures/tasks';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { UndoImportPreview } from './undo-import-preview';

const meta = {
  title: 'Domain/UndoImportPreview',
  component: UndoImportPreview,
  args: {
    open: true,
    onOpenChange: logAction('onOpenChange'),
    state: 'ready',
    agent: claudeCode,
    items: sampleUndoItems,
    onConfirm: logAction('onConfirm'),
    onRetry: logAction('onRetry'),
  },
} satisfies Meta<typeof UndoImportPreview>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Preview: Story = { name: 'Preview' };

export const WithConflicts: Story = {
  name: 'Conflicts and preserved only',
  args: { items: sampleUndoItems.filter((item) => item.effect === 'conflict' || item.effect === 'preserve') },
};

export const Applying: Story = { args: { state: 'applying' } };

export const Loading: Story = { args: { state: 'loading' } };

export const Invalid: Story = { args: { state: 'error' } };

export const NothingToUndo: Story = { name: 'Nothing to undo', args: { items: [] } };

export const WithCommentsAndContainers: Story = { name: 'With comments and containers', args: { items: sampleUndoItemsWithCleanup } };

export const ComDocs: Story = { name: 'Com docs', args: { items: sampleUndoItemsWithDocs } };

export const WithDocText: Story = { name: 'With doc text', args: { items: sampleUndoItemsWithDocText } };
