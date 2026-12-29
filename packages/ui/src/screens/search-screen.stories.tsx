import { useState } from 'react';

import { SEARCH_QUERY, TODAY, listOptions, searchDocItems, searchItems, searchResults, searchSemanticItems } from '#fixtures/tasks';
import { NO_SEARCH_FILTERS, type SearchFilters } from '#lib/domain';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { SearchScreen, type SearchScreenProps } from './search-screen';

function Interactive(props: SearchScreenProps) {
  const [query, setQuery] = useState(props.query);
  return (
    <SearchScreen
      {...props}
      query={query}
      onQueryChange={(value) => {
        setQuery(value);
        props.onQueryChange(value);
      }}
    />
  );
}

const meta = {
  title: 'Screens/Search',
  component: SearchScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    query: SEARCH_QUERY,
    state: 'ready',
    results: searchItems,
    degraded: false,
    today: TODAY,
    openTaskRef: null,
    onQueryChange: logAction('onQueryChange'),
    onOpenTask: logAction('onOpenTask'),
    onChangeTask: logAction('onChangeTask'),
    onRetry: logAction('onRetry'),
  },
  render: (args) => <Interactive {...args} />,
  decorators: [
    (Story) => (
      <AppFrame section="search">
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof SearchScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Empty: Story = { args: { query: '', results: [] } };

export const NoResults: Story = { name: 'No results', args: { query: 'pgvector', results: [] } };

export const Degraded: Story = { name: 'Search by meaning unavailable', args: { degraded: true, results: searchItems.slice(1, 4) } };

export const NoResultsUnavailable: Story = {
  name: 'No results with search unavailable',
  args: { query: 'pgvector', results: [], degraded: true },
};

export const SemanticOnly: Story = { name: 'Only by meaning', args: { query: 'edit conflict', results: searchSemanticItems } };

export const Loading: Story = { args: { state: 'loading', results: [] } };

export const Invalid: Story = { args: { state: 'error', results: [] } };

export const WithMoreResults: Story = {
  name: 'With more results',
  args: { hasMore: true, onLoadMore: logAction('onLoadMore') },
};

export const LoadingMore: Story = { name: 'Loading more', args: { hasMore: true, loadingMore: true, onLoadMore: logAction('onLoadMore') } };

export const LoadMoreFailed: Story = {
  name: 'Error loading more',
  args: { hasMore: true, loadMoreError: true, onLoadMore: logAction('onLoadMore') },
};

export const WithAssignee: Story = {
  name: 'With the Assignee column',
  args: { columns: ['priority', 'due', 'estimate', 'type', 'assignee', 'updated-by'] },
};

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };

function WithFiltersDemo({ initial, ...props }: SearchScreenProps & { initial?: SearchFilters }) {
  const [filters, setFilters] = useState<SearchFilters>(
    initial ?? {
      kind: 'all',
      listIds: ['l-backend', 'l-interface'],
      statusGroups: ['active'],
      period: { kind: 'custom', from: '2026-10-20', to: '2026-10-27' },
    },
  );
  return <Interactive {...props} filters={filters} onFiltersChange={setFilters} lists={listOptions} />;
}

export const WithFilters: Story = { name: 'With filters', args: { results: searchResults }, render: (args) => <WithFiltersDemo {...args} /> };

export const WithFiltersOnMobile: Story = {
  name: 'With filters on mobile',
  args: { results: searchResults },
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  render: (args) => <WithFiltersDemo {...args} />,
};

export const SoDocs: Story = {
  name: 'Docs only',
  args: { results: searchDocItems },
  render: (args) => <WithFiltersDemo {...args} initial={{ ...NO_SEARCH_FILTERS, kind: 'doc' }} />,
};

export const DocsAndStatusFilter: Story = {
  name: 'Docs and status filter',
  args: { results: searchResults },
  render: (args) => <WithFiltersDemo {...args} initial={{ ...NO_SEARCH_FILTERS, statusGroups: ['active'] }} />,
};

export const SoDocsComStatus: Story = {
  name: 'Docs only with status filter',
  args: { results: [] },
  render: (args) => <WithFiltersDemo {...args} initial={{ ...NO_SEARCH_FILTERS, kind: 'doc', statusGroups: ['active'] }} />,
};
