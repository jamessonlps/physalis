import {
  docStatusConnecting,
  docStatusOffline,
  docStatusSaved,
  docStatusSaving,
  docYDocFrom,
  emptyDocBlocks,
  linkedDocPair,
  sampleAgentParagraph,
  sampleDocBlocks,
  sampleMentionCandidates,
} from '#fixtures/doc-editor';
import { sampleDoc, sampleDocAgentEditing } from '#fixtures/workspace';
import type { DocScreenEditor } from '#lib/doc-block-editor';

import { MOBILE_GLOBALS } from '../../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../../storybook/csf';
import { AgentEditingNotice, DocPresence } from '../doc-presence';
import { DocBlockPanel, type DocBlockPanelProps } from './doc-block-panel';

const meta = {
  title: 'Domain/Block editor',
  parameters: { layout: 'padded' },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function editorOf(ydoc: DocScreenEditor['ydoc'], overrides: Partial<DocScreenEditor> = {}): DocScreenEditor {
  return {
    ydoc,
    status: docStatusSaved,
    mentionCandidates: sampleMentionCandidates,
    onMentionQueryChange: logAction('onMentionQueryChange'),
    onReload: logAction('onReload'),
    ...overrides,
  };
}

function panel(editor: DocScreenEditor, doc: DocBlockPanelProps['doc'] = sampleDoc): Pick<Story, 'render'> {
  return {
    render: () => (
      <div className="max-w-doc">
        <DocBlockPanel
          doc={doc}
          editor={editor}
          onOpenRef={logAction('onOpenRef')}
          onOpenTask={logAction('onOpenTask')}
          onOpenDoc={logAction('onOpenDoc')}
        />
      </div>
    ),
  };
}

export const Empty: Story = {
  ...panel(editorOf(docYDocFrom(emptyDocBlocks)), { title: sampleDoc.title, contentMd: '' }),
};

export const WithContent: Story = {
  name: 'With content',
  ...panel(editorOf(docYDocFrom(sampleDocBlocks))),
};

export const Saving: Story = { ...panel(editorOf(docYDocFrom(sampleDocBlocks), { status: docStatusSaving })) };

export const Saved: Story = { ...panel(editorOf(docYDocFrom(sampleDocBlocks))) };

export const Connecting: Story = { ...panel(editorOf(docYDocFrom([]), { status: docStatusConnecting })) };

export const ConnectionLost: Story = {
  name: 'Connection lost',
  ...panel(editorOf(docYDocFrom(sampleDocBlocks), { status: docStatusOffline })),
};

export const OldSchema: Story = {
  name: 'Old schema',
  ...panel(editorOf(docYDocFrom(sampleDocBlocks), { lock: 'schema_outdated' })),
};

export const NewerVersion: Story = {
  name: 'Newer version',
  ...panel(editorOf(docYDocFrom(sampleDocBlocks), { lock: 'schema_unsupported' })),
};

export const SizeLimit: Story = {
  name: 'Size limit',
  ...panel(editorOf(docYDocFrom(sampleDocBlocks), { lock: 'too_big' })),
};

export const AgentEditing: Story = {
  name: 'Agent editing',
  render: () => (
    <div className="flex max-w-doc flex-col gap-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm text-muted-foreground">
        <DocPresence editors={sampleDocAgentEditing.editors} />
      </div>
      <AgentEditingNotice editors={sampleDocAgentEditing.editors} />
      <DocBlockPanel
        doc={sampleDocAgentEditing}
        editor={editorOf(docYDocFrom([...sampleDocBlocks, sampleAgentParagraph]))}
        onOpenTask={logAction('onOpenTask')}
        onOpenDoc={logAction('onOpenDoc')}
      />
    </div>
  ),
};

const [abaA, abaB] = linkedDocPair(sampleDocBlocks);

export const TwoTabs: Story = {
  name: 'Two of tabs',
  render: () => (
    <div className="grid gap-6 lg:grid-cols-2">
      <DocBlockPanel doc={sampleDoc} editor={editorOf(abaA)} onOpenTask={logAction('onOpenTask')} onOpenDoc={logAction('onOpenDoc')} />
      <DocBlockPanel doc={sampleDoc} editor={editorOf(abaB)} onOpenTask={logAction('onOpenTask')} onOpenDoc={logAction('onOpenDoc')} />
    </div>
  ),
};

export const Mobile: Story = {
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  ...panel(editorOf(docYDocFrom(sampleDocBlocks))),
};
