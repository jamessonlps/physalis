import {
  NOW,
  endedSession,
  sampleSession,
  sampleSessionChanges,
  sampleSessionChangesWithComment,
  sampleSessionChangesWithDoc,
  sampleSessionChangesWithMoves,
  sampleSessionChangesWithRenames,
  sampleUndoItems,
  sampleUndoItemsWithDetails,
  sampleUndoItemsWithMoves,
  sampleUndoItemsWithDocs,
} from '#fixtures/tasks';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { WorkPeriodScreen } from './work-period-screen';

const meta = {
  title: 'Screens/Settings/Work period',
  component: WorkPeriodScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    state: 'ready',
    connection: { id: 'tok-1', name: 'Claude Code on the laptop' },
    period: endedSession,
    changes: sampleSessionChanges,
    now: NOW,
    undoOpen: false,
    undoState: 'ready',
    undoItems: sampleUndoItems,
    onUndoOpenChange: logAction('onUndoOpenChange'),
    onConfirmUndo: logAction('onConfirmUndo'),
    onOpenTask: logAction('onOpenTask'),
    onRetry: logAction('onRetry'),
  },
  decorators: [
    (Story) => (
      <AppFrame section="settings">
        <Story />
      </AppFrame>
    ),
  ],
} satisfies Meta<typeof WorkPeriodScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const InProgress: Story = { name: 'In progress', args: { period: sampleSession } };

export const WithAgentComment: Story = { name: 'With comment from the agent', args: { changes: sampleSessionChangesWithComment } };

export const WithAgentDoc: Story = { name: 'With doc from the agent', args: { changes: sampleSessionChangesWithDoc, undoItems: sampleUndoItemsWithDocs } };

export const NoWrites: Story = { name: 'No writes', args: { period: sampleSession, changes: [] } };

export const NoWritesWithUndo: Story = {
  name: 'No writes in the list, with something to undo',
  args: { period: endedSession, changes: [], undoAvailable: true },
};

export const NoTime: Story = {
  name: 'No time',
  args: { changes: sampleSessionChanges.map((change) => ({ ...change, at: null, location: '' })) },
};

export const MoreWrites: Story = {
  name: 'More writes',
  args: { hasMoreChanges: true, onLoadMoreChanges: logAction('onLoadMoreChanges') },
};

export const ServerTotals: Story = {
  name: 'Server totals',
  args: { hasMoreChanges: true, onLoadMoreChanges: logAction('onLoadMoreChanges'), totals: { created: 84, updated: 17, commented: 3, renamed: 0, archived: 0, trashed: 0, restored: 0, moved: 0 } },
};

export const UndoPeriod: Story = { name: 'Undo period', args: { undoOpen: true } };

export const UndoWithDetails: Story = {
  name: 'Undo with details',
  args: { changes: sampleSessionChangesWithRenames, undoOpen: true, undoItems: sampleUndoItemsWithDetails },
};

export const WithRenames: Story = {
  name: 'With renames',
  args: { changes: sampleSessionChangesWithRenames },
};

export const UndoWithMoves: Story = {
  name: 'Undo with moves',
  args: { changes: sampleSessionChangesWithMoves, undoOpen: true, undoItems: sampleUndoItemsWithMoves },
};

export const WithMoves: Story = {
  name: 'With moves',
  args: { changes: sampleSessionChangesWithMoves },
};

export const PeriodUndone: Story = { name: 'Period undone', args: { period: endedSession, undone: true } };

export const Loading: Story = { args: { state: 'loading', period: null, changes: [] } };

export const Invalid: Story = { args: { state: 'error', period: null, changes: [] } };

export const NotFound: Story = { name: 'Not found', args: { state: 'not-found', period: null, changes: [] } };

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };
