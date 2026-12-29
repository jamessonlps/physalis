import type { WorkspaceId } from '@physalis/contracts';
import { activity, items } from '@physalis/db';
import { sql } from 'drizzle-orm';
import type { Transaction } from './transaction.ts';

export async function scrubPurgedActivity(tx: Transaction, workspaceId: WorkspaceId, ids: readonly string[]): Promise<void> {
  await tx.execute(sql`select set_config('physalis.activity_scrub', 'on', true)`);
  await tx.execute(sql`
    update ${activity}
    set item_id = null, before = jsonb_build_object('ref', ${items.ref}), after = null
    from ${items}
    where ${activity.workspaceId} = ${workspaceId}
      and ${items.workspaceId} = ${activity.workspaceId}
      and ${items.id} = ${activity.itemId}
      and ${activity.itemId} in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`);
  await tx.execute(sql`select set_config('physalis.activity_scrub', 'off', true)`);
}

export async function scrubStructuredText(tx: Transaction, workspaceId: WorkspaceId, kind: 'task' | 'doc', purged: readonly { id: string; ref: string }[]): Promise<void> {
  const refs = sql.join(purged.map((item) => sql`${item.ref}`), sql`, `);
  const ids = sql.join(purged.map((item) => sql`${item.id}`), sql`, `);
  const cards = kind === 'task' ? ['citations', 'tasks'] : ['citations'];
  await tx.execute(sql`
    update chat_messages
    set parts = (
      select jsonb_agg(
        case
          when part ->> 'type' = 'citations' then jsonb_set(part, '{items}', (
            select coalesce(jsonb_agg(case when item ->> 'kind' = ${kind} and item ->> 'ref' in (${refs})
              then item || jsonb_build_object('title', item ->> 'ref', 'excerpt', item ->> 'ref') else item end), '[]'::jsonb)
            from jsonb_array_elements(part -> 'items') as item))
          when part ->> 'type' = 'doc_action' and ${kind}::text = 'doc' and part ->> 'ref' in (${refs})
            then part || jsonb_build_object('title', part ->> 'ref', 'docState', 'gone')
          when part ->> 'type' = 'doc_edit' and ${kind}::text = 'doc' and part ->> 'ref' in (${refs})
            then part || jsonb_build_object('title', part ->> 'ref', 'docState', 'gone')
          when part ->> 'type' = 'structure_action' and ${kind}::text = 'doc' and part ->> 'nodeKind' = 'doc' and part ->> 'ref' in (${refs})
            then part || jsonb_build_object('name', part ->> 'ref', 'nodeState', 'gone')
          when part ->> 'type' = 'tasks' and ${kind}::text = 'task' then jsonb_set(part, '{items}', (
            select coalesce(jsonb_agg(case when item ->> 'ref' in (${refs}) then item || jsonb_build_object('title', item ->> 'ref') else item end), '[]'::jsonb)
            from jsonb_array_elements(part -> 'items') as item))
          else part
        end order by position)
      from jsonb_array_elements(parts) with ordinality as element(part, position))
    where workspace_id = ${workspaceId}
      and (exists (
        select 1 from jsonb_array_elements(parts) as part, jsonb_array_elements(coalesce(part -> 'items', '[]'::jsonb)) as item
        where part ->> 'type' in (${sql.join(cards.map((card) => sql`${card}`), sql`, `)}) and item ->> 'ref' in (${refs}))
        or (${kind}::text = 'doc' and exists (
          select 1 from jsonb_array_elements(parts) as part where part ->> 'type' in ('doc_action', 'doc_edit', 'structure_action') and part ->> 'ref' in (${refs}))))`);
  if (kind === 'task') {
    await tx.execute(sql`
      update mutation_plans
      set labels = jsonb_set(labels, '{tasks}', (
        select jsonb_object_agg(entry.key, case when entry.key in (${ids}) then jsonb_build_object('ref', entry.value ->> 'ref', 'title', entry.value ->> 'ref') else entry.value end)
        from jsonb_each(labels -> 'tasks') as entry))
      where workspace_id = ${workspaceId}
        and exists (select 1 from jsonb_each(labels -> 'tasks') as entry where entry.key in (${ids}))`);
  }
  await tx.execute(sql`delete from idempotency_keys where workspace_id = ${workspaceId} and response::text ~ ${purged.map((item) => item.id).join('|')}`);
}
