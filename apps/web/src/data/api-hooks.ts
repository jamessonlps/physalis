import { accountHooks } from './api-areas/account';
import { agentSessionHooks } from './api-areas/agent-sessions';
import { aiActionHooks } from './api-areas/ai-actions';
import { aiSettingsHooks } from './api-areas/ai-settings';
import { attachmentHooks } from './api-areas/attachments';
import { backupHooks } from './api-areas/backup';
import { chatHooks } from './api-areas/chat';
import { commentHooks } from './api-areas/comments';
import { dependencyHooks } from './api-areas/dependencies';
import { docEditorHooks } from './api-areas/doc-editor';
import { docHooks } from './api-areas/docs';
import { docVersionHooks } from './api-areas/doc-versions';
import { favoriteHooks } from './api-areas/favorites';
import { githubHooks } from './api-areas/github';
import { oauthHooks } from './api-areas/oauth';
import { goldenReviewHooks } from './api-areas/golden-review';
import { fieldHooks } from './api-areas/fields';
import { importHooks } from './api-areas/imports';
import { itemReferenceHooks } from './api-areas/item-references';
import { liveUpdatesHooks } from './api-areas/live-updates';
import { notificationHooks } from './api-areas/notifications';
import { organizeHooks } from './api-areas/organize';
import { planHooks } from './api-areas/plans';
import { reminderHooks } from './api-areas/reminders';
import { searchHooks } from './api-areas/search';
import { sessionHooks } from './api-areas/session';
import { statusHooks } from './api-areas/statuses';
import { structureHooks } from './api-areas/structure';
import { tagHooks } from './api-areas/tags';
import { taskHooks } from './api-areas/tasks';
import { trashHooks } from './api-areas/trash';
import { viewHooks } from './api-areas/views';
import type { DataHooks } from './hook-types';

export const apiHooks: DataHooks = {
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
  ...itemReferenceHooks,
  ...githubHooks,
  ...oauthHooks,
  ...favoriteHooks,
  ...docHooks,
  ...docVersionHooks,
  useDocEditor: docEditorHooks.useDocEditor,
  ...reminderHooks,
  ...dependencyHooks,
  ...notificationHooks,
  ...importHooks,
  ...organizeHooks,
  ...attachmentHooks,
  ...aiActionHooks,
  ...planHooks,
  ...chatHooks,
  ...goldenReviewHooks,
  ...statusHooks,
  ...trashHooks,
  useLiveUpdates: liveUpdatesHooks.useLiveUpdates,
};
