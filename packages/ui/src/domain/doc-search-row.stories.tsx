import { searchDocLongLocation, searchDocNoSnippet, searchDocSemantic, searchDocWords } from '#fixtures/tasks';

import type { Meta, StoryObj } from '../storybook/csf';
import { DocSearchRow } from './doc-search-row';

const meta = {
  title: 'Domain/DocSearchRow',
  component: DocSearchRow,
  args: { result: searchDocWords },
  decorators: [
    (Story) => (
      <div className="@container max-w-3xl border-t border-border">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof DocSearchRow>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const FoundBySemantics: Story = { name: 'Found by meaning', args: { result: searchDocSemantic } };

export const NoExcerpt: Story = { name: 'No passage', args: { result: searchDocNoSnippet } };

export const LongLocation: Story = { name: 'Long location', args: { result: searchDocLongLocation } };
