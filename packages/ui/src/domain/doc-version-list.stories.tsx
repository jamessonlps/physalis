import { docVersionsSample } from '#fixtures/doc-versions';
import { NOW } from '#fixtures/tasks';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { DocVersionList } from './doc-version-list';

const meta = {
  title: 'Domain/DocVersionList',
  component: DocVersionList,
  args: {
    state: 'ready',
    entries: docVersionsSample,
    now: NOW,
    timeZone: 'America/Sao_Paulo',
    selectedId: null,
    onSelect: logAction('onSelect'),
    onLoadMore: logAction('onLoadMore'),
    onRetry: logAction('onRetry'),
    onOpenConversation: logAction('onOpenConversation'),
  },
  decorators: [
    (Story) => (
      <div className="w-96 max-w-full p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof DocVersionList>;

export default meta;
type Story = StoryObj<typeof meta>;

export const List: Story = { args: { selectedId: 'v-6' } };

export const Loading: Story = { args: { state: 'loading' } };

export const Empty: Story = { args: { entries: [] } };

export const Invalid: Story = { args: { state: 'error' } };

export const LoadMore: Story = { name: 'Load more', args: { hasMore: true } };

export const ReadOnly: Story = { name: 'Read only', args: { readOnly: true } };
