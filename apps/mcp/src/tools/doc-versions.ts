import {
  GetDocVersionToolInput,
  GetDocVersionToolOutput,
  ListDocVersionsToolInput,
  ListDocVersionsToolOutput,
  validation,
  type DocVersionListItem,
  type McpDocVersion,
  type McpDocVersionOrigin,
} from '@physalis/contracts';
import { DomainFailure, requestHash } from '@physalis/core';
import { largestFitting } from '../budget.ts';
import { decodeMcpCursor, encodeMcpCursor } from '../cursors.ts';
import { endWithoutSplitting } from '../resources.ts';
import { fitsLimit, pageFromCore } from './collection.ts';
import { defineTool } from './define.ts';

function originOf(origin: DocVersionListItem['origin']): McpDocVersionOrigin {
  return origin.kind === 'brain' ? { kind: 'brain' } : origin;
}

function toMcpVersion(version: DocVersionListItem): McpDocVersion {
  return {
    id: version.id,
    seq: version.seq,
    via: version.via,
    authors: version.authors,
    createdAt: version.createdAt,
    updatedAt: version.updatedAt,
    summary: version.summary,
    origin: originOf(version.origin),
    current: version.current,
  };
}

export const listDocVersionsTool = defineTool({
  name: 'list_doc_versions',
  title: 'List the versions of a doc',
  description:
    'Lists the version history of a doc (by id or ref, DOC-7), from the newest version to the oldest: for each one the number (seq), the way it came (the first version kept, the person in the editor, an MCP agent, the Brain, a restore of a version, or the undo of a work period), the authors by name, when it was written, how many top-level blocks were added, removed and changed, where it came from (the work period of the agent by name, also the period an undo undid; the restored version) and whether it is the current one. ' +
    'Read one version with get_doc_version (its text and the comparison with the previous version or with the current one). ' +
    'You cannot restore a version: to bring a text back, rewrite it with edit_doc, which is versioned too. ' +
    'A doc outside the places of your connection, in a "Local only" space, archived or in the "Trash" is not_found, like one that does not exist. ' +
    'It paginates by cursor (limit per page, up to 50; when nextCursor is not null, repeat the call with it as cursor) and cuts the response at the size limit. ' +
    'Read: always allowed inside the places of your connection.',
  readOnly: true,
  input: ListDocVersionsToolInput,
  output: ListDocVersionsToolOutput,
  async run(tool, args) {
    const { core, ctx } = tool;
    let current: string | null = null;
    const read = async (limit: number) => {
      const page = await core.listDocVersions(ctx, args.doc, { cursor: args.cursor, limit });
      current = page.current;
      return { items: page.items.map(toMcpVersion), nextCursor: page.nextCursor };
    };
    const first = await read(args.limit);
    return pageFromCore(tool, first, read, (items, nextCursor) => ({ items, nextCursor, current, trace_id: ctx.traceId }));
  },
});

export const getDocVersionTool = defineTool({
  name: 'get_doc_version',
  title: 'Read a version of a doc',
  description:
    'Reads one version of a doc: doc (the id or the ref, DOC-7) and versionId (from list_doc_versions); a version of another doc is not_found. ' +
    'compare picks the comparison: previous (the default: what changed in this version, before = the previous version, after = this one) or current (what restoring it would change now, before = this version, after = the current one). ' +
    'The response has the version (seq, way, authors, dates, summary, origin), comparedWith (the other version of the comparison; null on the first version compared with the previous one, when everything is added), its Markdown in text (from offset, in UTF-16 units) and the passages that differ (runs of top-level blocks, each with the blocks before and after; hunkStart is the index of the first passage of the page among all hunkCount passages). ' +
    'Both are cut at the size limit: when the text is cut, nextOffset says where it goes on (call again with offset); the passages go on with nextCursor: when it is not null, call again with it as cursor (the text is not repeated, and text is null). A cursor is stale when the comparison changed (another current version). ' +
    'You cannot restore a version: to bring a text back, rewrite it with edit_doc. ' +
    'A doc outside the places of your connection, in a "Local only" space, archived or in the "Trash" is not_found, like one that does not exist. ' +
    'Read: always allowed inside the places of your connection.',
  readOnly: true,
  input: GetDocVersionToolInput,
  output: GetDocVersionToolOutput,
  async run(tool, args) {
    const { core, ctx } = tool;
    const read = await core.readDocVersion(ctx, args.doc, args.versionId, { compare: args.compare });
    const content = read.contentMd;
    const hunks = read.hunks;
    const scope = {
      kind: 'get_doc_version',
      fingerprint: requestHash('mcp_get_doc_version_list', [read.version.id, read.compare, read.comparedWith ?? '', ...hunks.map((hunk) => hunk.id)]),
    } as const;
    const continuing = args.cursor !== undefined;
    const hunkStart = args.cursor === undefined ? 0 : decodeMcpCursor(args.cursor, scope);
    const offset = continuing ? 0 : (args.offset ?? 0);
    if (offset > content.length) throw new DomainFailure(validation([{ path: ['offset'], code: 'too_big' }]));
    const version = toMcpVersion(read.version);
    const render = (end: number | null, count: number): GetDocVersionToolOutput => {
      const page = hunks.slice(hunkStart, hunkStart + count);
      const next = hunkStart + count < hunks.length ? encodeMcpCursor(scope, hunkStart + count) : null;
      const text = end === null ? null : { offset, end, length: content.length, contentMd: content.slice(offset, end) };
      return {
        version,
        compare: read.compare,
        comparedWith: read.comparedWith,
        text,
        nextOffset: end !== null && end < content.length ? end : null,
        hunks: page,
        hunkCount: hunks.length,
        hunkStart,
        nextCursor: next,
        trace_id: ctx.traceId,
      };
    };
    const rest = hunks.length - hunkStart;
    if (continuing) {
      return render(null, largestFitting(Math.min(1, rest), rest, (n) => fitsLimit(tool, render(null, n))));
    }
    const remaining = content.length - offset;
    const endOf = (n: number) => endWithoutSplitting(content, offset, offset + n);
    const units = largestFitting(Math.min(1, remaining), remaining, (n) => fitsLimit(tool, render(endOf(n), 0)));
    const end = endOf(units);
    if (end < content.length) return render(end, 0);
    const count = largestFitting(remaining === 0 ? Math.min(1, rest) : 0, rest, (n) => fitsLimit(tool, render(end, n)));
    return render(end, count);
  },
});
