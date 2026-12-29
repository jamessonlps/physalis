import { chatCitations } from '#fixtures/chat';
import type { ChatCitation } from '#lib/chat';

import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { Citation, CitationSources } from './citation';

const [doc, task] = chatCitations;
const first: ChatCitation = doc ?? { n: 1, kind: 'doc', ref: 'Doc', title: 'Doc', revision: 1, excerpt: '' };
const second: ChatCitation = task ?? first;

const meta = {
  title: 'Domain/Citation',
  component: Citation,
  args: { citation: first, onOpen: logAction('onOpen') },
  decorators: [
    (Story) => (
      <div className="min-h-80 max-w-chat">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Citation>;

export default meta;
type Story = StoryObj<typeof meta>;

export const InText: Story = {
  name: 'In the text',
  render: (args) => (
    <p className="text-base leading-prose">
      Search runs two layers at the same time and fuses the results
      <Citation {...args} citation={first} />. Before turning on the fusion, the p95 still needs measuring
      <Citation {...args} citation={second} />.
    </p>
  ),
};

export const PopoverOpen: Story = {
  name: 'Popover open',
  args: { defaultOpen: true },
};

export const TaskPopover: Story = {
  name: 'Task popover',
  args: { citation: second, defaultOpen: true },
};

export const NoOpenButton: Story = {
  name: 'Without Open button',
  render: (args) => <Citation citation={args.citation} defaultOpen />,
};

export const Source: Story = {
  name: 'List source',
  args: { variant: 'source' },
};

export const Sources: Story = {
  render: () => <CitationSources citations={chatCitations} onOpen={logAction('onOpen')} />,
};

export const SourceOpenInList: Story = {
  name: 'Source open in the list',
  args: { variant: 'source', citation: second, defaultOpen: true },
};

const fileCitation: ChatCitation = {
  n: 3,
  kind: 'file',
  ref: 'FILE-12',
  title: 'signed-contract.pdf',
  revision: 1,
  excerpt: 'The late fee is 2% per month, counted from the first business day after the due date.',
  where: 'Attached to TASK-135',
};

export const FileWithLink: Story = {
  name: 'File with link',
  args: { citation: { ...fileCitation, downloadUrl: '#file' }, defaultOpen: true },
};

export const FileWithoutLink: Story = {
  name: 'File without link',
  args: { citation: fileCitation, defaultOpen: true },
};
