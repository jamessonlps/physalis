import { ChatHierarchyOutput, type ExecutionContextInput, type McpHierarchyNode } from '@physalis/contracts';
import { spaces, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, eq } from 'drizzle-orm';
import { hierarchyNodesOf, type TreeNode } from '../domain/chat-structure-actions.ts';
import { hierarchyNodesInScope } from '../../hierarchy/index.ts';
import { parseContext, WHOLE_WORKSPACE } from '../../../shared/domain/index.ts';
import { assertActorInWorkspace, FEATURES, inTransaction, spanAttributes } from '../../../shared/persistence/index.ts';

function treeNodeOf(node: McpHierarchyNode): TreeNode {
  switch (node.kind) {
    case 'space':
      return { kind: 'space', id: node.id, name: node.name, spaceId: node.id, parentId: null };
    case 'folder':
      return { kind: 'folder', id: node.id, name: node.name, spaceId: node.spaceId, parentId: node.parentFolderId ?? node.spaceId };
    case 'list':
      return { kind: 'list', id: node.id, name: node.name, spaceId: node.spaceId, parentId: node.folderId ?? node.spaceId };
  }
}

export async function listChatHierarchy(db: Database, context: ExecutionContextInput, options: { readonly hideLocalOnly: boolean }): Promise<ChatHierarchyOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.hierarchyRead, spanAttributes(ctx, FEATURES.chat), () =>
    inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const nodes = await hierarchyNodesInScope(tx, ctx.workspaceId, { roots: WHOLE_WORKSPACE, hideLocalOnly: options.hideLocalOnly });
      const localOnly = options.hideLocalOnly
        ? []
        : await tx.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.workspaceId, ctx.workspaceId), eq(spaces.aiPolicy, 'local_only')));
      return ChatHierarchyOutput.parse(hierarchyNodesOf(nodes.map(treeNodeOf), new Set(localOnly.map((row) => row.id))));
    }),
  );
}
