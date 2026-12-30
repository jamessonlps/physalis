import { useState } from 'react';

import { groupDocs, isGroupOpen, withFoldersCollapsed, withFoldersOpen, withoutEmptyGroups, type DocGroup } from '#lib/docs-outline';
import type { DocSummary, SpaceNode } from '#lib/domain';

interface OutlineChoices {
  toggled: ReadonlySet<string>;
  expanded: ReadonlySet<string>;
}

export interface DocsOutline {
  groups: DocGroup[];
  term: string;
  isOpen: (group: DocGroup) => boolean;
  toggleOpen: (group: DocGroup) => void;
  showsAllDocs: (group: DocGroup) => boolean;
  toggleAllDocs: (group: DocGroup) => void;
  expandAll: () => void;
  collapseFolders: () => void;
}

const NONE: ReadonlySet<string> = new Set();
const NO_CHOICES: OutlineChoices = { toggled: NONE, expanded: NONE };

function flipped(keys: ReadonlySet<string>, key: string): ReadonlySet<string> {
  const next = new Set(keys);
  if (!next.delete(key)) next.add(key);
  return next;
}

export function useDocsOutline(spaces: readonly SpaceNode[], docs: readonly DocSummary[], query: string, defaultToggled: readonly string[]): DocsOutline {
  const term = query.trim();
  const isSearch = term !== '';
  const [browsing, setBrowsing] = useState<OutlineChoices>(() => ({ toggled: new Set(defaultToggled), expanded: NONE }));
  const [searching, setSearching] = useState({ term, choices: NO_CHOICES });
  const everything = groupDocs(spaces, docs);
  const groups = isSearch ? withoutEmptyGroups(everything) : everything;
  const searchChoices = searching.term === term ? searching.choices : NO_CHOICES;
  const choices = isSearch ? searchChoices : browsing;

  function choose(change: Partial<OutlineChoices>) {
    const next = { ...choices, ...change };
    if (isSearch) setSearching({ term, choices: next });
    else setBrowsing(next);
  }

  return {
    groups,
    term,
    isOpen: (group) => isGroupOpen(group, isSearch, choices.toggled),
    toggleOpen: ({ key }) => {
      choose({ toggled: flipped(choices.toggled, key) });
    },
    showsAllDocs: ({ key }) => choices.expanded.has(key),
    toggleAllDocs: ({ key }) => {
      choose({ expanded: flipped(choices.expanded, key) });
    },
    expandAll: () => {
      choose({ toggled: withFoldersOpen(groups, isSearch) });
    },
    collapseFolders: () => {
      choose({ toggled: withFoldersCollapsed(groups, isSearch, choices.toggled) });
    },
  };
}
