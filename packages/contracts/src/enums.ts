import './zod-runtime.ts';
import { z } from 'zod';

export const ACTOR_KINDS = ['user', 'agent'] as const;
export const ActorKind = z.enum(ACTOR_KINDS);
export type ActorKind = z.infer<typeof ActorKind>;

export const STATUS_GROUPS = ['not_started', 'active', 'closed'] as const;
export const StatusGroup = z.enum(STATUS_GROUPS);
export type StatusGroup = z.infer<typeof StatusGroup>;
