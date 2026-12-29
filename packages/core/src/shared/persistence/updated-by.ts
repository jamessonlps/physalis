import { activity, items } from '@physalis/db';
import { sql } from 'drizzle-orm';

export const UPDATED_BY_ACTOR_ID = sql<string | null>`(
  select ${activity.actorId}
  from ${activity}
  where ${activity.workspaceId} = ${items.workspaceId}
    and ${activity.itemId} = ${items.id}
    and ${activity.revision} = ${items.revision}
  order by ${activity.createdAt} desc, ${activity.id} desc
  limit 1
)`;

export const ARCHIVED_BY_ACTOR_ID = sql<string>`coalesce(
  (
    select ${activity.actorId}
    from ${activity}
    where ${activity.workspaceId} = ${items.workspaceId}
      and ${activity.itemId} = ${items.id}
      and jsonb_typeof(${activity.after} -> 'archivedAt') = 'string'
    order by ${activity.createdAt} desc, ${activity.id} desc
    limit 1
  ),
  ${items.authorActorId}
)`;
