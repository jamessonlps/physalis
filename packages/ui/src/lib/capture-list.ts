import type { ListOption } from '#lib/domain';

export function captureListId(
  chosenListId: string | null,
  defaultListId: string | null,
  lists: readonly Pick<ListOption, 'id'>[],
): string | null {
  return chosenListId ?? defaultListId ?? lists[0]?.id ?? null;
}
