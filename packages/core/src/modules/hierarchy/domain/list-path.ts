export const PATH_SEPARATOR = ' › ';

export function joinNamePath(names: readonly string[]): string {
  return names.join(PATH_SEPARATOR);
}

export function joinListPath(space: string, folders: readonly string[], list: string): string {
  return joinNamePath([space, ...folders, list]);
}

export interface NamedPlace {
  readonly kind: 'space' | 'folder' | 'list';
  readonly id: string;
}

export interface PlaceNames {
  readonly spaces: ReadonlyMap<string, string>;
  readonly folders: ReadonlyMap<string, { readonly name: string; readonly spaceId: string; readonly pathIds: readonly string[] }>;
  readonly lists: ReadonlyMap<string, { readonly name: string; readonly spaceId: string; readonly folderId: string | null }>;
}

export function placeNamePath(place: NamedPlace, names: PlaceNames): string[] {
  const named = (ids: readonly string[], ofFolders: boolean) =>
    ids.flatMap((id) => {
      const name = ofFolders ? names.folders.get(id)?.name : names.spaces.get(id);
      return name === undefined ? [] : [name];
    });
  switch (place.kind) {
    case 'space':
      return named([place.id], false);
    case 'folder': {
      const folder = names.folders.get(place.id);
      return folder === undefined ? [] : [...named([folder.spaceId], false), ...named(folder.pathIds, true)];
    }
    case 'list': {
      const list = names.lists.get(place.id);
      if (list === undefined) return [];
      const folderPath = list.folderId === null ? [] : (names.folders.get(list.folderId)?.pathIds ?? []);
      return [...named([list.spaceId], false), ...named(folderPath, true), list.name];
    }
  }
}
