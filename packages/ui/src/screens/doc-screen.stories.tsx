import { docVersionDetailCurrent, docVersionsSample } from '#fixtures/doc-versions';
import { docStatusSaved, docYDocFrom, emptyDocBlocks, sampleDocBlocks, sampleDocPeers, sampleMentionCandidates } from '#fixtures/doc-editor';
import { referenceRowsOfDoc, taskLinkTargets } from '#fixtures/references';
import { NOW } from '#fixtures/tasks';
import { WIDE_STORY } from '#fixtures/viewports';
import {
  attachmentUploading,
  sampleDoc,
  sampleDocAgentEditing,
  sampleDocEmpty,
  sampleDocImported,
  sampleSpacesWithDocs,
} from '#fixtures/workspace';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { DocScreen, type DocScreenReferences } from './doc-screen';

function editorWith(blocks: Parameters<typeof docYDocFrom>[0]) {
  return {
    ydoc: docYDocFrom(blocks),
    status: docStatusSaved,
    mentionCandidates: sampleMentionCandidates,
    onMentionQueryChange: logAction('onMentionQueryChange'),
    onReload: logAction('onReload'),
  };
}

const editorWithContent = editorWith(sampleDocBlocks);
const editorEmpty = editorWith(emptyDocBlocks);
const editorMobile = editorWith(sampleDocBlocks);
const editorWithTabs = { ...editorWith(sampleDocBlocks), peers: sampleDocPeers };

const meta = {
  title: 'Screens/Doc',
  component: DocScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    state: 'ready',
    doc: sampleDoc,
    now: NOW,
    onRename: logAction('onRename'),
    onCopyLink: logAction('onCopyLink'),
    onOpenTask: logAction('onOpenTask'),
    onUploadFiles: logAction('onUploadFiles'),
    onRetryUpload: logAction('onRetryUpload'),
    onRemoveAttachment: logAction('onRemoveAttachment'),
    onRetry: logAction('onRetry'),
  },
  decorators: [
    (Story) => (
      <AppFrame section="doc" activeDocId="doc-search" activeListId="l-backend" library={{ docCount: 6, imports: true }} spaces={sampleSpacesWithDocs}>
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof DocScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Empty: Story = { args: { doc: sampleDocEmpty } };

export const BlankWithoutImport: Story = { name: 'Blank without import', args: { doc: sampleDocEmpty, importsAvailable: false } };

export const AgentEditing: Story = { name: 'Agent editing', args: { doc: sampleDocAgentEditing } };

export const Imported: Story = { name: 'Imported from Obsidian', args: { doc: sampleDocImported } };

export const UploadingAttachment: Story = {
  name: 'Uploading attachment',
  args: { doc: { ...sampleDoc, attachments: [attachmentUploading, ...sampleDoc.attachments] } },
};

export const Loading: Story = { args: { state: 'loading', doc: null } };

export const Invalid: Story = { args: { state: 'error', doc: null } };

export const NotFound: Story = { name: 'Not found', args: { state: 'not-found', doc: null, requestedId: 'doc-99' } };

export const MoreActions: Story = {
  name: 'More actions',
  args: { onArchive: logAction('onArchive'), onDelete: logAction('onDelete'), defaultMenuOpen: true },
};

export const Unavailable: Story = { name: 'Unavailable', args: { state: 'not-found', doc: null, requestedId: 'DOC-12' } };

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };

export const MobileAgentEditing: Story = {
  name: 'Mobile with agent editing',
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  args: { doc: sampleDocAgentEditing },
};

export const ComEditor: Story = {
  name: 'Com editor',
  render: (args) => <DocScreen {...args} onOpenDoc={logAction('onOpenDoc')} editor={editorWithContent} />,
};

export const WithEmptyEditor: Story = {
  name: 'With empty editor',
  args: { doc: sampleDocEmpty },
  render: (args) => <DocScreen {...args} onOpenDoc={logAction('onOpenDoc')} editor={editorEmpty} />,
};

export const MobileWithEditor: Story = {
  name: 'Mobile with editor',
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  render: (args) => <DocScreen {...args} onOpenDoc={logAction('onOpenDoc')} editor={editorMobile} />,
};

export const WithOtherTabs: Story = {
  name: 'With other tabs',
  render: (args) => <DocScreen {...args} onOpenDoc={logAction('onOpenDoc')} editor={editorWithTabs} />,
};

export const WideScreen: Story = { name: 'Wide screen', ...WIDE_STORY, args: { doc: sampleDocImported } };

const historyArgs = {
  open: true,
  onOpenChange: logAction('onOpenChange'),
  list: { state: 'ready' as const, entries: docVersionsSample, timeZone: 'America/Sao_Paulo', onSelect: logAction('onSelect'), hasMore: true, onLoadMore: logAction('onLoadMore') },
  view: null,
};

export const WithVersionHistory: Story = {
  name: 'With version history',
  render: (args) => <DocScreen {...args} onArchive={logAction('onArchive')} onDelete={logAction('onDelete')} editor={editorWithContent} versions={historyArgs} />,
};

export const MobileWithVersionHistory: Story = {
  name: 'Mobile with version history',
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  render: (args) => (
    <DocScreen
      {...args}
      versions={{
        ...historyArgs,
        view: {
          state: 'ready',
          detail: docVersionDetailCurrent,
          compare: 'current',
          restore: { kind: 'idle' },
          onCompareChange: logAction('onCompareChange'),
          onRestoreVersion: logAction('onRestoreVersion'),
          onRestoreHunk: logAction('onRestoreHunk'),
          onBack: logAction('onBack'),
        },
      }}
    />
  ),
};

const referencesArgs = {
  open: true,
  onOpenChange: logAction('onOpenChange'),
  state: 'ready',
  items: referenceRowsOfDoc,
  total: referenceRowsOfDoc.length,
  candidates: taskLinkTargets,
  search: { onQueryChange: logAction('onQueryChange') },
  onLinkTask: logAction('onLinkTask'),
  onUnlinkTask: logAction('onUnlinkTask'),
  onLoadMore: logAction('onLoadMore'),
  onRetry: logAction('onRetry'),
} satisfies DocScreenReferences;

export const WithReferences: Story = {
  name: 'With references',
  render: (args) => <DocScreen {...args} onOpenDoc={logAction('onOpenDoc')} editor={editorWithContent} references={referencesArgs} />,
};

export const ReferencesButton: Story = {
  name: 'References button',
  args: { references: { ...referencesArgs, open: false } },
};

export const EmptyReferences: Story = {
  name: 'Empty references',
  args: { references: { ...referencesArgs, items: [], total: 0 } },
};

export const LoadingReferences: Story = {
  name: 'Loading references',
  args: { references: { ...referencesArgs, state: 'loading', items: [], total: 0 } },
};

export const ReferencesFailed: Story = {
  name: 'Error in references',
  args: { references: { ...referencesArgs, state: 'error', items: [], total: 0 } },
};

export const ReferencesWithShowMore: Story = {
  name: 'References with show more',
  args: { references: { ...referencesArgs, total: 130, hasMore: true } },
};

export const ReferencesOnMobile: Story = {
  name: 'References on mobile',
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  args: { references: referencesArgs },
};
