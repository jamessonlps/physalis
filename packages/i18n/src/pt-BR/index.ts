import type { Messages } from '../messages.ts';
import type { MessageTools } from '../tools.ts';
import account from './account.ts';
import activity from './activity.ts';
import aiSettings from './ai-settings.ts';
import approvals from './approvals.ts';
import auth from './auth.ts';
import backup from './backup.ts';
import chat from './chat.ts';
import common from './common.ts';
import connections from './connections.ts';
import docs from './docs.ts';
import errors from './errors.ts';
import format from './format.ts';
import github from './github.ts';
import goldenSet from './golden-set.ts';
import imports from './imports.ts';
import lists from './lists.ts';
import myWork from './my-work.ts';
import notifications from './notifications.ts';
import organize from './organize.ts';
import search from './search.ts';
import shell from './shell.ts';
import tasks from './tasks.ts';
import trash from './trash.ts';

export default (tools: MessageTools): Messages => {
  const build = <Area>(area: (tools: MessageTools) => Area): Area => area(tools);
  return {
    common: build(common),
    format: build(format),
    shell: build(shell),
    auth: build(auth),
    myWork: build(myWork),
    search: build(search),
    docs: build(docs),
    tasks: build(tasks),
    lists: build(lists),
    organize: build(organize),
    chat: build(chat),
    approvals: build(approvals),
    notifications: build(notifications),
    trash: build(trash),
    imports: build(imports),
    connections: build(connections),
    github: build(github),
    backup: build(backup),
    aiSettings: build(aiSettings),
    account: build(account),
    goldenSet: build(goldenSet),
    activity: build(activity),
    errors: build(errors),
  };
};
