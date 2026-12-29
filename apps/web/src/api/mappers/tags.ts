import type { Tag, TagUsage } from '@physalis/ui';

export function toTag(tag: Tag): Tag {
  return { id: tag.id, name: tag.name, color: tag.color };
}

export function toTagUsage(tag: TagUsage): TagUsage {
  return { ...toTag(tag), taskCount: tag.taskCount };
}
