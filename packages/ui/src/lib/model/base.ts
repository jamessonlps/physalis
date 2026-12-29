import { m } from '@physalis/i18n';

export type StatusGroup = 'not-started' | 'active' | 'closed';

export const STATUS_GROUPS: readonly StatusGroup[] = ['not-started', 'active', 'closed'];

export const STATUS_GROUP_LABEL: Record<StatusGroup, string> = {
  'not-started': m.common.statusGroupNotStarted,
  active: m.common.statusGroupActive,
  closed: m.common.statusGroupClosed,
};

export interface Status {
  id: string;
  name: string;
  group: StatusGroup;
  color?: CategoryColor;
}

export type Priority = 'urgent' | 'high' | 'normal' | 'none';

export const PRIORITIES: readonly Priority[] = ['urgent', 'high', 'normal', 'none'];

export const PRIORITY_LABEL: Record<Priority, string> = {
  urgent: m.common.priorityUrgent,
  high: m.common.priorityHigh,
  normal: m.common.priorityNormal,
  none: m.common.priorityNone,
};

export const PRIORITY_RANK: Record<Priority, number> = { urgent: 0, high: 1, normal: 2, none: 3 };

export type TaskType = 'task' | 'bug' | 'improvement' | 'research' | 'milestone';

export const TASK_TYPES: readonly TaskType[] = ['task', 'bug', 'improvement', 'research', 'milestone'];

export const TASK_TYPE_LABEL: Record<TaskType, string> = {
  task: m.common.taskTypeTask,
  bug: m.common.taskTypeBug,
  improvement: m.common.taskTypeImprovement,
  research: m.common.taskTypeResearch,
  milestone: m.common.taskTypeMilestone,
};

export type ActorKind = 'human' | 'agent';

export interface Actor {
  id: string;
  name: string;
  kind: ActorKind;
  isCurrentUser?: boolean;
}

export interface PathSegment {
  id: string;
  name: string;
  kind: 'space' | 'folder' | 'list';
}

export const CATEGORY_COLORS = ['gray', 'brown', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'red'] as const;

export type CategoryColor = (typeof CATEGORY_COLORS)[number];

export const CATEGORY_COLOR_LABEL: Record<CategoryColor, string> = {
  gray: m.common.colorGray,
  brown: m.common.colorBrown,
  orange: m.common.colorOrange,
  yellow: m.common.colorYellow,
  green: m.common.colorGreen,
  teal: m.common.colorTeal,
  blue: m.common.colorBlue,
  purple: m.common.colorPurple,
  pink: m.common.colorPink,
  red: m.common.colorRed,
};

export function isCategoryColor(value: unknown): value is CategoryColor {
  return CATEGORY_COLORS.some((color) => color === value);
}
