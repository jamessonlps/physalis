import { useState } from 'react';

import { archivedDocItems, archivedItems } from '#fixtures/organize';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { ArchivedScreen, type ArchivedDocsPanel, type ArchivedScreenProps, type ArchivedTab } from './archived-screen';

function Interactive(props: ArchivedScreenProps) {
  const [query, setQuery] = useState(props.query);
  const [tab, setTab] = useState<ArchivedTab>(props.tab ?? 'tasks');
  const term = query.trim().toLocaleLowerCase('en');
  const items = props.state === 'ready' ? props.items.filter((item) => `${item.located.task.ref} ${item.located.task.title}`.toLocaleLowerCase('en').includes(term)) : props.items;
  const docs =
    props.docs === undefined || props.docs.state !== 'ready'
      ? props.docs
      : { ...props.docs, items: props.docs.items.filter((item) => `${item.id} ${item.title}`.toLocaleLowerCase('en').includes(term)) };
  return (
    <ArchivedScreen
      {...props}
      items={items}
      {...(docs ? { docs } : {})}
      tab={tab}
      onTabChange={(next) => {
        setTab(next);
        props.onTabChange?.(next);
      }}
      query={query}
      onQueryChange={(next) => {
        setQuery(next);
        props.onQueryChange(next);
      }}
    />
  );
}

const docsPanel: ArchivedDocsPanel = {
  state: 'ready',
  items: archivedDocItems,
  total: archivedDocItems.length,
  onRestore: logAction('onRestoreDoc'),
  onRetry: logAction('onRetryDocs'),
};

const meta = {
  title: 'Screens/Archived',
  component: ArchivedScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    state: 'ready',
    items: archivedItems,
    total: archivedItems.length,
    query: '',
    onQueryChange: logAction('onQueryChange'),
    onRestore: logAction('onRestore'),
    onRetry: logAction('onRetry'),
  },
  render: (args) => <Interactive {...args} />,
  decorators: [
    (Story) => (
      <AppFrame section="archived" organization={{ pendingApprovals: 3 }} archived>
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof ArchivedScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Restoring: Story = { args: { restoringRef: 'TASK-088' } };

export const WithSearch: Story = { name: 'With search', args: { query: 'obsidian', items: archivedItems.slice(1, 2) } };

export const NoResults: Story = { name: 'No results in search', args: { query: 'pgvector', items: [] } };

export const Empty: Story = { args: { items: [], total: 0 } };

export const Loading: Story = { args: { state: 'loading', items: [], total: 0 } };

export const Invalid: Story = { args: { state: 'error', items: [], total: 0 } };

export const WithMoreToLoad: Story = {
  name: 'With more to load',
  args: { total: 105, hasMore: true, onLoadMore: logAction('onLoadMore') },
};

export const LoadingMore: Story = {
  name: 'Loading more',
  args: { total: 105, hasMore: true, loadingMore: true, onLoadMore: logAction('onLoadMore') },
};

export const LoadMoreFailed: Story = {
  name: 'Error loading more',
  args: { total: 105, hasMore: true, loadMoreError: true, onLoadMore: logAction('onLoadMore') },
};

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };

export const AbaDocs: Story = { name: 'Aba Docs', args: { tab: 'docs', docs: docsPanel } };

export const DocsTabEmpty: Story = { name: 'Empty Docs tab', args: { tab: 'docs', docs: { ...docsPanel, items: [], total: 0 } } };

export const DocsTabLoading: Story = { name: 'Docs tab loading', args: { tab: 'docs', docs: { ...docsPanel, state: 'loading', items: [], total: 0 } } };

export const DocsTabWithError: Story = { name: 'Docs tab with error', args: { tab: 'docs', docs: { ...docsPanel, state: 'error', items: [], total: 0 } } };

export const DocsTabWithMoreToLoad: Story = {
  name: 'Docs tab with more to load',
  args: { tab: 'docs', docs: { ...docsPanel, total: 105, hasMore: true, onLoadMore: logAction('onLoadMoreDocs') } },
};

export const DocsTabRestoring: Story = { name: 'Docs tab restoring', args: { tab: 'docs', docs: { ...docsPanel, restoringRef: 'DOC-17' } } };

export const DocsTabOnMobile: Story = { name: 'Docs tab on mobile', globals: MOBILE_GLOBALS, tags: ['mobile'], args: { tab: 'docs', docs: docsPanel } };
