import { accountHooks } from './mock-areas/account';
import { agentSessionHooks } from './mock-areas/agent-sessions';
import { aiActionHooks } from './mock-areas/ai-actions';
import { aiSettingsHooks } from './mock-areas/ai-settings';
import { attachmentHooks } from './mock-areas/attachments';
import { backupHooks } from './mock-areas/backup';
import { chatHooks } from './mock-areas/chat';
import { commentHooks } from './mock-areas/comments';
import { dependencyHooks } from './mock-areas/dependencies';
import { docEditorHooks } from './mock-areas/doc-editor';
import { docHooks } from './mock-areas/docs';
import { docVersionHooks } from './mock-areas/doc-versions';
import { favoriteHooks } from './mock-areas/favorites';
import { fieldHooks } from './mock-areas/fields';
import { githubHooks } from './mock-areas/github';
import { goldenReviewHooks } from './mock-areas/golden-review';
import { importHooks } from './mock-areas/imports';
import { itemReferenceHooks } from './mock-areas/item-references';
import { liveUpdatesHooks } from './mock-areas/live-updates';
import { notificationHooks } from './mock-areas/notifications';
import { oauthHooks } from './mock-areas/oauth';
import { organizeHooks } from './mock-areas/organize';
import { planHooks } from './mock-areas/plans';
import { reminderHooks } from './mock-areas/reminders';
import { searchHooks } from './mock-areas/search';
import { sessionHooks } from './mock-areas/session';
import { statusHooks } from './mock-areas/statuses';
import { structureHooks } from './mock-areas/structure';
import { tagHooks } from './mock-areas/tags';
import { taskHooks } from './mock-areas/tasks';
import { trashHooks } from './mock-areas/trash';
import { viewHooks } from './mock-areas/views';
import type { DataHooks } from './hook-types';

export const mockHooks: DataHooks = {
  ...sessionHooks,
  ...accountHooks,
  ...structureHooks,
  ...taskHooks,
  ...viewHooks,
  ...searchHooks,
  ...agentSessionHooks,
  ...backupHooks,
  ...aiSettingsHooks,
  ...tagHooks,
  ...fieldHooks,
  ...commentHooks,
  ...favoriteHooks,
  ...docHooks,
  ...docVersionHooks,
  ...docEditorHooks,
  ...reminderHooks,
  ...dependencyHooks,
  ...itemReferenceHooks,
  ...githubHooks,
  ...oauthHooks,
  ...importHooks,
  ...notificationHooks,
  ...organizeHooks,
  ...attachmentHooks,
  ...planHooks,
  ...chatHooks,
  ...goldenReviewHooks,
  ...trashHooks,
  ...statusHooks,
  ...aiActionHooks,
  ...liveUpdatesHooks,
};
