import { docVersionDetailCurrent, docVersionDetailPrevious } from '#fixtures/doc-versions';
import { NOW } from '#fixtures/tasks';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { DocVersionView } from './doc-version-view';

const meta = {
  title: 'Domain/DocVersionView',
  component: DocVersionView,
  args: {
    state: 'ready',
    detail: docVersionDetailPrevious,
    now: NOW,
    compare: 'previous',
    restore: { kind: 'idle' },
    onCompareChange: logAction('onCompareChange'),
    onRestoreVersion: logAction('onRestoreVersion'),
    onRestoreHunk: logAction('onRestoreHunk'),
    onRetry: logAction('onRetry'),
    onBack: logAction('onBack'),
  },
  decorators: [
    (Story) => (
      <div className="w-full max-w-xl p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof DocVersionView>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Version: Story = { name: 'Version' };

export const WhatChanged: Story = { name: 'What changed' };

export const CompareWithCurrent: Story = { name: 'Compare with current', args: { detail: docVersionDetailCurrent, compare: 'current' } };

export const Restoring: Story = { args: { restore: { kind: 'restoring', target: { kind: 'version' } } } };

export const Refused: Story = { args: { detail: docVersionDetailCurrent, compare: 'current', restore: { kind: 'refused', reason: 'changed_after' } } };
