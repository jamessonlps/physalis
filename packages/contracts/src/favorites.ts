import './zod-runtime.ts';
import { z } from 'zod';
import { ListId, TaskId, TaskRef } from './ids.ts';
import { IsoDateTime } from './tasks.ts';

export const FAVORITE_OPERATIONS = ['set_favorite', 'unset_favorite'] as const;
export const FavoriteOperation = z.enum(FAVORITE_OPERATIONS);
export type FavoriteOperation = z.infer<typeof FavoriteOperation>;

export const FavoriteKind = z.enum(['list', 'task']);
export type FavoriteKind = z.infer<typeof FavoriteKind>;

export const FavoriteList = z.object({ listId: ListId, favoritedAt: IsoDateTime });
export type FavoriteList = z.infer<typeof FavoriteList>;

export const FavoriteTask = z.object({ taskId: TaskId, ref: TaskRef, title: z.string(), favoritedAt: IsoDateTime });
export type FavoriteTask = z.infer<typeof FavoriteTask>;

export const ListFavoritesOutput = z.object({ lists: z.array(FavoriteList), tasks: z.array(FavoriteTask) });
export type ListFavoritesOutput = z.infer<typeof ListFavoritesOutput>;

export const FavoriteWriteResponse = z.object({ kind: FavoriteKind, id: z.uuid(), favorite: z.boolean() });
export type FavoriteWriteResponse = z.infer<typeof FavoriteWriteResponse>;
