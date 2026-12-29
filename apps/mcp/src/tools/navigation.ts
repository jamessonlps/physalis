import {
  GetListToolInput,
  GetListToolOutput,
  ListActorsToolInput,
  ListActorsToolOutput,
  ListHierarchyToolInput,
  ListHierarchyToolOutput,
  ListTagsToolInput,
  ListTagsToolOutput,
  type McpActor,
  type Tag,
} from '@physalis/contracts';
import { pageCollection } from './collection.ts';
import { defineTool } from './define.ts';

export const listHierarchyTool = defineTool({
  name: 'list_hierarchy',
  title: 'List the spaces, folders and lists',
  description:
    'Lists the tree the places of your connection reach: spaces, folders (up to 4 levels) and lists, with the id and the name of each (the ids go in listId, location, spaceId, folderId and parentFolderId of the other tools). ' +
    'The nodes come flat, in sidebar order, depth first: each space, then each of its folders followed by its subfolders (each with what is inside it) and then the lists of the folder, then the lists at the top of the space; ' +
    'a folder carries its spaceId and its parentFolderId (null at the first level of the space, and also when the parent is above the places of your connection), and a list carries its spaceId and its folderId (null when it is at the top of the space). ' +
    'places are the places of your connection (kind workspace, or kind space, folder or list with its id), each with path, the names of the place and of its ancestors (for example Work › Projects; empty for the workspace): ' +
    'with a place on a folder or a list the tree starts at that place, without its ancestors; a path empty on a place that is not the workspace means the place is in a "Local only" space, so nothing under it shows up. ' +
    'Archived spaces, folders and lists, and the "Local only" spaces, never show up. ' +
    'It cuts the response at the size limit and paginates by cursor: when nextCursor is not null, repeat the call with it as cursor. ' +
    'Read: always allowed inside the places of your connection.',
  readOnly: true,
  input: ListHierarchyToolInput,
  output: ListHierarchyToolOutput,
  async run(tool, args) {
    const { core, ctx } = tool;
    const { places, nodes } = await core.listHierarchyInScope(ctx);
    return pageCollection(tool, {
      kind: 'list_hierarchy',
      all: nodes,
      cursor: args.cursor,
      render: (items, nextCursor) => ({ places, items, nextCursor, trace_id: ctx.traceId }),
    });
  },
});

export const listActorsTool = defineTool({
  name: 'list_actors',
  title: 'List the people and agents',
  description:
    'Lists the people and agents of the workspace with id, name and kind: person, agent or system (the Brain, the chat assistant). ' +
    'The id of a person (or agent) goes in assigneeActorId of create_task and update_task, and is the actorId of list_tasks filters. ' +
    'People come first, then agents, then the system actor, each by name. No e-mail and nothing about the login. ' +
    'It does not depend on the places of your connection: actors belong to the workspace. It cuts the response at the size limit and paginates by cursor: when nextCursor is not null, repeat the call with it as cursor. ' +
    'Read: always allowed inside the places of your connection.',
  readOnly: true,
  input: ListActorsToolInput,
  output: ListActorsToolOutput,
  async run(tool, args) {
    const { core, ctx } = tool;
    const actors: McpActor[] = await core.listMcpActors(ctx);
    return pageCollection(tool, {
      kind: 'list_actors',
      all: actors,
      cursor: args.cursor,
      render: (items, nextCursor) => ({ items, nextCursor, trace_id: ctx.traceId }),
    });
  },
});

function byName(first: Tag, second: Tag): number {
  const names = first.name.toLowerCase().localeCompare(second.name.toLowerCase(), 'en');
  return names !== 0 ? names : first.id.localeCompare(second.id, 'en');
}

export const listTagsTool = defineTool({
  name: 'list_tags',
  title: 'List the tags',
  description:
    'Lists the tags of the workspace with id, name and color, by name. ' +
    'set_task_tags takes the tag name (add and remove), and list_tasks filters by the tag id (filters.tagIds). ' +
    'It cuts the response at the size limit and paginates by cursor: when nextCursor is not null, repeat the call with it as cursor. ' +
    'Read: always allowed inside the places of your connection.',
  readOnly: true,
  input: ListTagsToolInput,
  output: ListTagsToolOutput,
  async run(tool, args) {
    const { core, ctx } = tool;
    const { items: usage } = await core.listTags(ctx);
    const tags: Tag[] = usage.map(({ id, name, color }) => ({ id, name, color })).sort(byName);
    return pageCollection(tool, {
      kind: 'list_tags',
      all: tags,
      cursor: args.cursor,
      render: (items, nextCursor) => ({ items, nextCursor, trace_id: ctx.traceId }),
    });
  },
});

export const getListTool = defineTool({
  name: 'get_list',
  title: 'Read a list: where it is, its statuses and fields',
  description:
    'Reads a list by id: its name, where it sits (the space and path.folders, the folders from the first level down to the one that holds the list, each with id and name; the folders above the places of your connection are left out), ' +
    'its statuses by group and position, in the same format as list_tasks (the status id goes in statusId of create_task and update_task), ' +
    'and the custom fields active in the list (id, name, type and, in a dropdown, the options with id and label; the ids are used by set_task_fields). ' +
    'Read it before creating a task in the list. ' +
    'A list outside the places of your connection, archived or in a "Local only" space is not_found. ' +
    'Read: always allowed inside the places of your connection.',
  readOnly: true,
  input: GetListToolInput,
  output: GetListToolOutput,
  async run(tool, args) {
    const { core, ctx } = tool;
    const found = await core.getListPath(ctx, args.listId);
    const statuses = await core.getListStatuses(ctx, args.listId);
    const { items: definitions } = await core.listFields(ctx);
    const fields = definitions
      .filter((definition) => definition.listIds.includes(found.list.id))
      .map(({ id, name, type, options }) => ({ id, name, type, options: options.map((option) => ({ id: option.id, label: option.label })) }));
    const list = { id: found.list.id, name: found.list.name };
    const path = { space: found.space, folders: [...found.folders] };
    return { list, path, statuses, fields, trace_id: ctx.traceId };
  },
});
