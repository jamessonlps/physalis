import { m } from '@physalis/i18n';

import type { HierarchyTarget } from '#lib/model/hierarchy';

export type ScreenState = 'loading' | 'ready' | 'error';

export type LinkDestination =
  | { kind: 'my-work' }
  | { kind: 'search'; query?: string }
  | { kind: 'list'; listId: string; viewId?: string }
  | { kind: 'board'; listId: string; viewId?: string }
  | { kind: 'archived' }
  | { kind: 'trash' }
  | { kind: 'approvals' }
  | { kind: 'approval'; planId: string }
  | { kind: 'move-task'; ref: string }
  | { kind: 'sign-in' }
  | { kind: 'onboarding' }
  | { kind: 'settings'; section: SettingsSection }
  | { kind: 'connection'; connectionId: string }
  | { kind: 'work-period'; connectionId: string; periodId: string }
  | { kind: 'notifications' }
  | { kind: 'task'; ref: string }
  | { kind: 'docs'; location?: HierarchyTarget }
  | { kind: 'doc'; docId: string }
  | { kind: 'obsidian-import' }
  | { kind: 'golden-review'; state: 'pending' | 'accepted' | 'rejected' };

export type SettingsSection = 'appearance' | 'account' | 'tags' | 'fields' | 'ai' | 'golden' | 'connections' | 'github' | 'backup';

export const SETTINGS_SECTIONS: readonly SettingsSection[] = ['appearance', 'account', 'tags', 'fields', 'ai', 'golden', 'connections', 'github', 'backup'];

export const SETTINGS_SECTION_LABEL: Record<SettingsSection, string> = {
  appearance: m.shell.sectionAppearance,
  account: m.shell.sectionAccount,
  tags: m.shell.sectionTags,
  fields: m.shell.sectionFields,
  ai: m.shell.sectionAi,
  golden: m.shell.sectionGolden,
  connections: m.shell.sectionConnections,
  github: m.shell.sectionGithub,
  backup: m.shell.sectionBackup,
};
