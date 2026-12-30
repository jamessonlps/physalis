import { useState } from 'react';

import { outlineDocs, outlineSpaces } from '#fixtures/docs-outline';
import { NOW } from '#fixtures/tasks';
import { sampleDocs } from '#fixtures/workspace';
import type { PathSegment } from '#lib/domain';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { sampleSpacesWithDocs } from '#fixtures/workspace';
import { DocsScreen, type DocsScreenProps } from './docs-screen';

const folder: PathSegment[] = [
  { id: 'sp-js', name: 'Physalis', kind: 'space' },
  { id: 'f-v00', name: 'v0.0', kind: 'folder' },
];

function Interactive(props: DocsScreenProps) {
  const [query, setQuery] = useState(props.query);
  const term = query.trim().toLocaleLowerCase('en');
  const docs =
    props.state === 'ready'
      ? props.docs.filter((doc) => `${doc.title} ${doc.excerpt}`.toLocaleLowerCase('en').includes(term))
      : props.docs;
  return (
    <DocsScreen
      {...props}
      docs={docs}
      query={query}
      onQueryChange={(next) => {
        setQuery(next);
        props.onQueryChange(next);
      }}
    />
  );
}

const meta = {
  title: 'Screens/Docs',
  component: DocsScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    state: 'ready',
    location: folder,
    spaces: sampleSpacesWithDocs,
    docs: sampleDocs,
    total: sampleDocs.length,
    query: '',
    onQueryChange: logAction('onQueryChange'),
    now: NOW,
    onCreateDoc: logAction('onCreateDoc'),
    onRetry: logAction('onRetry'),
  },
  render: (args) => <Interactive {...args} />,
  decorators: [
    (Story, { args }) => (
      <AppFrame section="docs" library={{ docCount: args.total, imports: true }} spaces={args.spaces} editing>
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof DocsScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

const everywhere = { location: [], spaces: outlineSpaces, docs: outlineDocs, total: outlineDocs.length };

export const AllDocs: Story = { name: 'All docs', args: everywhere };

export const AllDocsWithSearch: Story = { name: 'All docs, with search', args: { ...everywhere, query: 'review' } };

export const AllDocsFoldersOpen: Story = {
  name: 'All docs, with folders open',
  args: { ...everywhere, defaultToggled: ['folder:f-intake', 'folder:f-documents', 'folder:f-platform', 'space:sp-personal'] },
};

export const AllDocsLoading: Story = { name: 'All docs, loading', args: { ...everywhere, state: 'loading', docs: [], total: 0 } };

export const AllDocsMobile: Story = { name: 'All docs, on a phone', args: everywhere, globals: MOBILE_GLOBALS, tags: ['mobile'] };

export const WithSearch: Story = { name: 'With search', args: { query: 'restore', docs: sampleDocs.slice(3, 4) } };

export const NoResults: Story = { name: 'No results in search', args: { query: 'zzz', docs: [] } };

export const Empty: Story = { args: { docs: [], total: 0 } };

export const EmptyWithoutImport: Story = { name: 'Empty without import', args: { docs: [], total: 0, importsAvailable: false } };

export const Loading: Story = { args: { state: 'loading', docs: [], total: 0 } };

export const Invalid: Story = { args: { state: 'error', docs: [], total: 0 } };

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };
