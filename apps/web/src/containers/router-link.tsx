import type { AppLinkProps, SettingsSection } from '@physalis/ui';
import { Link, useParams } from '@tanstack/react-router';

import { BOARD_VIEW_ID, LIST_VIEW_ID } from '../data/hooks';

const SETTINGS_PATH = {
  appearance: '/settings/appearance',
  account: '/settings/account',
  tags: '/settings/tags',
  fields: '/settings/fields',
  ai: '/settings/ai',
  golden: '/settings/golden-set',
  connections: '/settings/connections',
  github: '/settings/github',
  backup: '/settings/backup',
} as const satisfies Record<SettingsSection, string>;

export function RouterLink({ to, ...props }: AppLinkProps) {
  const { listId: currentListId } = useParams({ strict: false });

  switch (to.kind) {
    case 'my-work':
      return <Link to="/" activeOptions={{ exact: true, includeSearch: false }} {...props} />;
    case 'search':
      return (
        <Link
          to="/search"
          search={to.query === undefined ? {} : { q: to.query }}
          activeOptions={{ includeSearch: false }}
          {...props}
        />
      );
    case 'sign-in':
      return <Link to="/sign-in" {...props} />;
    case 'onboarding':
      return <Link to="/first-access" {...props} />;
    case 'settings':
      return <Link to={SETTINGS_PATH[to.section]} activeOptions={{ includeSearch: false }} {...props} />;
    case 'notifications':
      return <Link to="/notifications" {...props} />;
    case 'task':
      return <Link to="/tasks/$ref" params={{ ref: to.ref }} {...props} />;
    case 'archived':
      return <Link to="/archived" {...props} />;
    case 'trash':
      return <Link to="/trash" {...props} />;
    case 'docs':
      return (
        <Link
          to="/docs"
          search={to.location === undefined ? {} : { location: `${to.location.kind}:${to.location.id}` }}
          activeOptions={{ exact: true, includeSearch: true }}
          {...props}
        />
      );
    case 'doc':
      return <Link to="/docs/$ref" params={{ ref: to.docId }} {...props} />;
    case 'obsidian-import':
      return <Link to="/imports/obsidian" {...props} />;
    case 'golden-review':
      return (
        <Link
          to="/settings/golden-set"
          search={to.state === 'pending' ? {} : { decision: to.state }}
          activeOptions={{ includeSearch: true }}
          {...props}
        />
      );
    case 'approvals':
      return <Link to="/approvals" activeOptions={{ includeSearch: false }} {...props} />;
    case 'approval':
      return <Link to="/approvals/$planId" params={{ planId: to.planId }} {...props} />;
    case 'move-task':
      return <Link to="/tasks/$ref/move" params={{ ref: to.ref }} {...props} />;
    case 'connection':
      return <Link to="/settings/connections/$connectionId" params={{ connectionId: to.connectionId }} {...props} />;
    case 'work-period':
      return (
        <Link
          to="/settings/connections/$connectionId/periods/$periodId"
          params={{ connectionId: to.connectionId, periodId: to.periodId }}
          {...props}
        />
      );
    case 'list':
    case 'board': {
      const opensBoard = to.kind === 'board' || to.viewId === undefined;
      const keepTask = to.listId === currentListId;
      const isViewTab = to.viewId !== undefined;
      const origin = to.viewId === LIST_VIEW_ID || to.viewId === BOARD_VIEW_ID;
      const search = (prev: { task?: string }) => ({
        ...(keepTask && prev.task ? { task: prev.task } : {}),
        ...(to.viewId === undefined || origin ? {} : { view: to.viewId }),
      });
      const activeOptions = isViewTab ? { exact: true, includeSearch: true } : { exact: true, includeSearch: false };
      return !opensBoard ? (
        <Link
          to="/lists/$listId"
          params={{ listId: to.listId }}
          search={search}
          activeOptions={activeOptions}
          {...props}
        />
      ) : (
        <Link
          to="/lists/$listId/board"
          params={{ listId: to.listId }}
          search={search}
          activeOptions={isViewTab ? activeOptions : { includeSearch: false }}
          {...props}
        />
      );
    }
  }
}
