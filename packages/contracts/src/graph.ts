import './zod-runtime.ts';
import { z } from 'zod';
import { Checklist } from './checklists.ts';
import { Comment } from './comments.ts';
import { StatusGroup } from './enums.ts';
import { FieldValue } from './field-values.ts';
import { FieldId, FieldOptionId, DocRef, ItemIdOrRef, TaskRef } from './ids.ts';
import { FieldType } from './fields.ts';

export const CONTEXT_RELATIONS = ['blocks', 'blocked_by', 'related', 'mentions', 'mentioned_by'] as const;
export const ContextRelation = z.enum(CONTEXT_RELATIONS);
export type ContextRelation = z.infer<typeof ContextRelation>;

export const CONTEXT_CATEGORIES = ['manual', 'extracted', 'inferred'] as const;
export const ContextCategory = z.enum(CONTEXT_CATEGORIES);
export type ContextCategory = z.infer<typeof ContextCategory>;

export const CONTEXT_EXCERPT_MAX = 240;
export const CONTEXT_DEPTH_DEFAULT = 1;
export const CONTEXT_DEPTH_MAX = 2;
export const CONTEXT_LIMIT_DEFAULT = 10;
export const CONTEXT_LIMIT_MAX = 25;
export const CONTEXT_NODES_MAX = 60;

export const ContextNode = z.object({
  id: z.uuid(),
  ref: z.union([TaskRef, DocRef]),
  kind: z.enum(['task', 'doc']),
  title: z.string(),
  excerpt: z.string().refine((value) => Array.from(value).length <= CONTEXT_EXCERPT_MAX, { error: 'The excerpt is over the limit.' }),
  statusGroup: StatusGroup.nullable(),
});
export type ContextNode = z.infer<typeof ContextNode>;

export const ContextNeighbor = z.object({
  node: ContextNode,
  depth: z.union([z.literal(1), z.literal(2)]),
  from: z.union([TaskRef, DocRef]),
  relation: ContextRelation,
  category: ContextCategory,
});
export type ContextNeighbor = z.infer<typeof ContextNeighbor>;

export const ExpandContextInput = z.object({
  ref: ItemIdOrRef,
  depth: z.int().min(1).max(CONTEXT_DEPTH_MAX).default(CONTEXT_DEPTH_DEFAULT),
  limit: z.int().min(1).max(CONTEXT_LIMIT_MAX).default(CONTEXT_LIMIT_DEFAULT),
  relations: z.array(ContextRelation).min(1).max(CONTEXT_RELATIONS.length).default([...CONTEXT_RELATIONS]),
});
export type ExpandContextInput = z.input<typeof ExpandContextInput>;
export type ParsedExpandContextInput = z.output<typeof ExpandContextInput>;

export const ExpandContextOutput = z.object({
  center: ContextNode,
  neighbors: z.array(ContextNeighbor).max(CONTEXT_NODES_MAX),
  omitted: z.int().min(0),
});
export type ExpandContextOutput = z.infer<typeof ExpandContextOutput>;

export const TASK_CONTENT_COMMENTS_LATEST = 5;

export const TaskContentField = z.object({
  id: FieldId,
  name: z.string(),
  type: FieldType,
  options: z.array(z.object({ id: FieldOptionId, label: z.string() })),
  value: FieldValue.nullable(),
});
export type TaskContentField = z.infer<typeof TaskContentField>;

export const TaskContentSummary = z.object({
  checklists: z.array(Checklist),
  fields: z.array(TaskContentField),
  comments: z.object({ total: z.int().min(0), latest: z.array(Comment).max(TASK_CONTENT_COMMENTS_LATEST) }),
});
export type TaskContentSummary = z.infer<typeof TaskContentSummary>;
