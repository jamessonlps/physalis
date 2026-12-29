import {
  MY_WORK_WEEK_END,
  MY_WORK_WEEK_START,
  NOW,
  TODAY,
  claudeCode,
  myWorkDone,
  myWorkOverdue,
  myWorkWeek,
  people,
  sampleChecklists,
  sampleComments,
  sampleDetail,
  sampleDetailRich,
  sampleDetailWithAssignee,
  sampleFieldValues,
  sampleFields,
  samplePath,
  sampleRefOptions,
  sampleReminders,
  sampleTags,
  statuses,
  you,
} from '#fixtures/tasks';
import {
  aiBasis,
  aiDescription,
  aiSubtasks,
  dependencyCandidates,
  sampleDetailAttachments,
  sampleDetailBlocked,
  sampleDetailDependencies,
  sampleDetailUploading,
} from '#fixtures/workspace';
import { pullRequestRows, pullRequestRowsMany, pullRequestRowsWithNotices } from '#fixtures/pull-requests';
import { docLinkTargets, docTitles, mentionOptions, referenceRowsAllOrigins, referenceRowsManyDocs } from '#fixtures/references';
import type { TaskAi } from '#lib/domain';
import { WORK_COLLAPSED_DEFAULT } from '#lib/my-work';

import { AppFrame, MOBILE_GLOBALS } from '../storybook/app-frame';
import { logAction, type Meta, type StoryObj } from '../storybook/csf';
import { MyWorkScreen } from './my-work-screen';
import {
  TaskScreen,
  type TaskScreenActions,
  type TaskScreenComments,
  type TaskScreenConflict,
  type TaskScreenDocs,
  type TaskScreenPullRequests,
  type TaskScreenMentions,
  type TaskScreenReminders,
  type TaskScreenSubtasks,
  type TaskScreenTags,
} from './task-screen';

const baseConflict = {
  onSimulate: logAction('onSimulateConflict'),
} satisfies TaskScreenConflict;
const baseSubtasks = {
  onChange: logAction('onSubtaskChange'),
  onCreate: logAction('onCreateSubtask'),
} satisfies TaskScreenSubtasks;
const baseActions = {
  onCopyRef: logAction('onCopyRef'),
  onCopyLink: logAction('onCopyLink'),
  onToggleFavorite: logAction('onToggleFavorite'),
  onDelete: logAction('onDeleteTask'),
} satisfies TaskScreenActions;
const baseTags = {
  items: sampleTags,
  onCreate: logAction('onCreateTag'),
} satisfies TaskScreenTags;
const baseComments = {
  refOptions: sampleRefOptions,
  onAdd: (markdown: string) => {
    logAction('onAddComment')(markdown);
    return true;
  },
  onEdit: logAction('onEditComment'),
  onDelete: logAction('onDeleteComment'),
} satisfies TaskScreenComments;
const baseReminders = {
  onAdd: logAction('onAddReminder'),
  onRemove: logAction('onRemoveReminder'),
  onRetry: logAction('onRetryReminder'),
} satisfies TaskScreenReminders;

const baseDocs = {
  state: 'ready',
  items: referenceRowsAllOrigins,
  total: referenceRowsAllOrigins.length,
  titles: docTitles,
  candidates: docLinkTargets,
  search: { onQueryChange: logAction('onDocQueryChange') },
  onLink: logAction('onLinkDoc'),
  onUnlink: logAction('onUnlinkDoc'),
  onOpen: logAction('onOpenDoc'),
  onRetry: logAction('onRetryDocs'),
} satisfies TaskScreenDocs;
const basePullRequests = {
  state: 'ready',
  items: pullRequestRows,
  onLink: async (url: string) => {
    logAction('onLinkPullRequest')(url);
    return Promise.resolve(url.includes('github.com') || url.includes('#') ? null : 'Paste the link of a GitHub pull request.');
  },
  onUnlink: logAction('onUnlinkPullRequest'),
  onRetry: logAction('onRetryPullRequests'),
} satisfies TaskScreenPullRequests;
const baseMentions = {
  options: mentionOptions,
  onQueryChange: logAction('onMentionQueryChange'),
} satisfies TaskScreenMentions;

const meta = {
  title: 'Screens/Task',
  component: TaskScreen,
  parameters: { layout: 'fullscreen' },
  args: {
    state: 'ready',
    task: sampleDetail,
    requestedRef: sampleDetail.ref,
    path: samplePath,
    statuses,
    assignees: people,
    today: TODAY,
    now: NOW,
    onChange: logAction('onChange'),
    conflict: baseConflict,
    subtasks: baseSubtasks,
    actions: baseActions,
    onOpenTask: logAction('onOpenTask'),
    onClose: logAction('onClose'),
    onRetry: logAction('onRetry'),
    tags: baseTags,
    currentUser: you,
    onChecklistChange: logAction('onChecklistChange'),
    comments: baseComments,
    reminders: baseReminders,
  },
  render: (args) => (
    <AppFrame section="my-work" panel={<TaskScreen {...args} />}>
      <MyWorkScreen
        state="ready"
        today={TODAY}
        weekStart={MY_WORK_WEEK_START}
        weekEnd={MY_WORK_WEEK_END}
        overdue={myWorkOverdue}
        week={myWorkWeek}
        done={myWorkDone}
        collapsed={WORK_COLLAPSED_DEFAULT}
        onCollapsedChange={logAction('onCollapsedChange')}
        onWeekChange={logAction('onWeekChange')}
        openTaskRef={args.task?.ref ?? null}
        onOpenTask={logAction('onOpenTask')}
        onChangeTask={logAction('onChangeTask')}
      />
    </AppFrame>
  ),
} satisfies Meta<typeof TaskScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { name: 'Default' };

export const Loading: Story = { args: { state: 'loading', task: null } };

export const Invalid: Story = { args: { state: 'error', task: null } };

export const ReviewConflict: Story = {
  name: 'Revision conflict',
  args: {
    conflict: {
      ...baseConflict,
      current: {
        actor: claudeCode,
        at: '2026-10-27T14:26:00-03:00',
        theirChanges: ['o status', 'description'],
        yourChanges: ['the priority'],
      },
      onResolve: logAction('onResolveConflict'),
    },
  },
};

export const NotFound: Story = {
  name: 'Not found',
  args: { state: 'not-found', task: null, requestedRef: 'TASK-999' },
};

export const NoDescription: Story = {
  name: 'No description or subtasks',
  args: { task: { ...sampleDetail, descriptionMd: '', subtaskItems: [], activity: [] } },
};

export const Subtask: Story = {
  args: { task: { ...sampleDetail, parent: { ref: 'TASK-104', title: 'Transactional quota of the creation session' } } },
};

export const Mobile: Story = { globals: MOBILE_GLOBALS, tags: ['mobile'] };

export const DeleteWithSubtasks: Story = {
  name: 'Delete with subtasks',
  args: { task: { ...sampleDetail, subtasks: { total: 3, closed: 1 } }, defaultDeleteOpen: true },
};

export const DeleteWithoutSubtasks: Story = {
  name: 'Delete without subtasks',
  args: { task: { ...sampleDetail, subtasks: { total: 0, closed: 0 } }, defaultDeleteOpen: true },
};

export const WithAssignee: Story = { name: 'With assignee', args: { task: sampleDetailWithAssignee } };

export const WithTags: Story = {
  name: 'With tags',
  args: { task: { ...sampleDetail, tags: sampleTags.slice(0, 3) } },
};

export const WithComments: Story = {
  name: 'With comments',
  args: { task: { ...sampleDetail, comments: sampleComments } },
};

export const ComChecklists: Story = {
  name: 'Com checklists',
  args: { task: { ...sampleDetail, checklists: sampleChecklists, checklist: { total: 7, closed: 3 } } },
};

export const WithCustomFields: Story = {
  name: 'With custom fields',
  args: { task: { ...sampleDetail, fields: sampleFieldValues }, fields: sampleFields },
};

export const Recurring: Story = {
  args: { task: { ...sampleDetail, recurrence: { rule: { kind: 'weekly', weekdays: [1, 3] }, from: 'due' } } },
};

export const WithReminders: Story = {
  name: 'With reminders',
  args: { task: { ...sampleDetail, reminders: sampleReminders } },
};

export const WithEverything: Story = {
  name: 'With all content',
  args: { task: sampleDetailRich, fields: sampleFields },
};

export const SoOV00: Story = {
  name: 'v0.0 only',
  args: { task: sampleDetailRich, fields: sampleFields, sections: [] },
};

export const OnlyV00OnMobile: Story = {
  name: 'v0.0 only on mobile',
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  args: { task: sampleDetailRich, fields: sampleFields, sections: [] },
};

export const WithEverythingOnMobile: Story = {
  name: 'With all content on mobile',
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  args: { task: sampleDetailRich, fields: sampleFields },
};

export const CommentFailed: Story = {
  name: 'Error commenting',
  args: {
    task: { ...sampleDetail, comments: sampleComments },
    comments: { ...baseComments, error: "The server didn't respond. Your text is still in the field; try again." },
  },
};

export const ReadCommentsFailed: Story = {
  name: 'Error reading the comments',
  args: {
    task: { ...sampleDetail, comments: [] },
    comments: {
      ...baseComments,
      failed: true,
      onRetry: logAction('onRetryComments'),
      onRefQueryChange: logAction('onRefQueryChange'),
    },
  },
};

export const SendingComment: Story = {
  name: 'Sending comment',
  args: { task: { ...sampleDetail, comments: sampleComments }, comments: { ...baseComments, pending: true } },
};

const attachmentActions = {
  attachments: {
    onUpload: logAction('onUploadFiles'),
    onRetry: logAction('onRetryUpload'),
    onRemove: logAction('onRemoveAttachment'),
  },
};

export const WithAttachments: Story = {
  name: 'With attachments',
  args: { task: sampleDetailAttachments, ...attachmentActions },
};

export const UploadingAttachment: Story = {
  name: 'Uploading attachment',
  args: { task: sampleDetailUploading, ...attachmentActions },
};

export const NoAttachments: Story = {
  name: 'Without attachments',
  args: { task: sampleDetail, ...attachmentActions },
};

export const AttachmentsOnMobile: Story = {
  name: 'Attachments on mobile',
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  args: { task: sampleDetailUploading, ...attachmentActions },
};

const dependencyActions = {
  dependencies: {
    candidates: dependencyCandidates,
    onChange: logAction('onDependencyChange'),
  },
};

export const WithDependencies: Story = {
  name: 'With dependencies',
  args: { task: sampleDetailDependencies, ...dependencyActions },
};

export const NoDependencies: Story = {
  name: 'Without dependencies',
  args: { task: sampleDetail, ...dependencyActions },
};

export const Blocked: Story = {
  args: { task: sampleDetailBlocked, ...dependencyActions },
};

export const BlockedOnMobile: Story = {
  name: 'Blocked on mobile',
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  args: { task: sampleDetailBlocked, ...dependencyActions },
};

function aiWith(patch: Partial<TaskAi>): TaskAi {
  return {
    description: { status: 'idle' },
    subtasks: { status: 'idle' },
    onGenerate: logAction('onGenerate'),
    onDiscard: logAction('onDiscard'),
    ...patch,
  };
}

export const WithAiActions: Story = {
  name: 'With AI actions',
  args: { task: { ...sampleDetail, descriptionMd: '', subtaskItems: [] }, ai: aiWith({}) },
};

export const GeneratingDescription: Story = {
  name: 'Generating the description',
  args: { task: { ...sampleDetail, descriptionMd: '' }, ai: aiWith({ description: { status: 'generating' } }) },
};

export const DescriptionGeneratedByAi: Story = {
  name: 'Description generated by AI',
  args: {
    task: { ...sampleDetail, descriptionMd: '' },
    ai: aiWith({ description: { status: 'ready', result: aiDescription, basis: aiBasis } }),
  },
};

export const DescriptionGeneratedReplacing: Story = {
  name: 'Description generated, replacing the current one',
  args: { ai: aiWith({ description: { status: 'ready', result: aiDescription, basis: aiBasis } }) },
};

export const DescriptionFailed: Story = {
  name: 'Error generating the description',
  args: {
    task: { ...sampleDetail, descriptionMd: '' },
    ai: aiWith({
      description: { status: 'error', message: "Brain didn't respond. The description wasn't written and nothing was changed. Try again." },
    }),
  },
};

export const SuggestedSubtasks: Story = {
  name: 'Suggested subtasks',
  args: {
    task: { ...sampleDetail, subtaskItems: [] },
    ai: aiWith({ subtasks: { status: 'ready', result: aiSubtasks, basis: ['the title', 'description'] } }),
  },
};

export const GeneratingSubtasks: Story = {
  name: 'Generating subtasks',
  args: { ai: aiWith({ subtasks: { status: 'generating' } }) },
};

export const SubtasksFailed: Story = {
  name: 'Error suggesting subtasks',
  args: {
    ai: aiWith({ subtasks: { status: 'error', message: "Brain didn't respond. No subtasks were created. Try again." } }),
  },
};

export const AiOnMobile: Story = {
  name: 'AI on mobile',
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  args: {
    task: { ...sampleDetail, descriptionMd: '' },
    ai: aiWith({
      description: { status: 'ready', result: aiDescription, basis: aiBasis },
      subtasks: { status: 'ready', result: aiSubtasks, basis: ['the title'] },
    }),
  },
};

export const ComDocs: Story = { name: 'Com docs', args: { docs: baseDocs, mentions: baseMentions } };

export const NoDocs: Story = { name: 'Without docs', args: { docs: { ...baseDocs, items: [], total: 0 }, mentions: baseMentions } };

export const LoadingDocs: Story = { name: 'Loading docs', args: { docs: { ...baseDocs, state: 'loading', items: [] }, mentions: baseMentions } };

export const DocsWithShowMore: Story = {
  name: 'Docs with show more',
  args: { docs: { ...baseDocs, items: referenceRowsManyDocs, total: 14, hasMore: true, onLoadMore: logAction('onLoadMoreDocs') }, mentions: baseMentions },
};

export const DocsFailed: Story = { name: 'Error in docs', args: { docs: { ...baseDocs, state: 'error', items: [] }, mentions: baseMentions } };

export const DescriptionWithAt: Story = {
  name: 'Description with @',
  args: {
    defaultDescriptionEditing: true,
    task: { ...sampleDetail, descriptionMd: 'The decision is in DOC-2. Still need to link it with @bus' },
    docs: baseDocs,
    mentions: baseMentions,
  },
};

export const DocsOnMobile: Story = { name: 'Docs on mobile', globals: MOBILE_GLOBALS, tags: ['mobile'], args: { docs: baseDocs, mentions: baseMentions } };

export const ComPullRequests: Story = { name: 'Com pull requests', args: { pullRequests: basePullRequests } };

export const PullRequestsWithWarnings: Story = { name: 'Pull requests with warnings', args: { pullRequests: { ...basePullRequests, items: pullRequestRowsWithNotices } } };

export const NoPullRequests: Story = { name: 'No pull requests', args: { pullRequests: { ...basePullRequests, items: [] } } };

export const LoadingPullRequests: Story = { name: 'Loading pull requests', args: { pullRequests: { ...basePullRequests, state: 'loading', items: [] } } };

export const PullRequestsFailed: Story = { name: 'Error in pull requests', args: { pullRequests: { ...basePullRequests, state: 'error', items: [] } } };

export const MoreThanThreePullRequests: Story = { name: 'More than three pull requests', args: { pullRequests: { ...basePullRequests, items: pullRequestRowsMany } } };

export const PullRequestsReadOnly: Story = {
  name: 'Read-only pull requests',
  args: { pullRequests: { state: 'ready', items: pullRequestRows } },
};

export const PullRequestsOnMobile: Story = {
  name: 'Pull requests on mobile',
  globals: MOBILE_GLOBALS,
  tags: ['mobile'],
  args: { pullRequests: basePullRequests },
};
