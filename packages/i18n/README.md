# @physalis/i18n

Texts of the Physalis interface. English defines the keys and the types; the other languages are checked against it.
Only `packages/ui` and `apps/web` import this package.

## Using a message

```ts
import { m } from '@physalis/i18n';

m.common.goToMyWork; // a plain string
m.shell.searchRef({ ref: 'TASK-1' }); // with parameters: a function of one object
```

Add the key to `src/en/<area>.ts` and to `src/pt-BR/<area>.ts`, in camelCase, without repeating the area name. The area
files are fixed; do not add one without need.

```ts
// src/en/<area>.ts
import type { MessageTools } from '../tools.ts';

export default (t: MessageTools) => ({
  title: 'Tasks',
  count: (p: { count: number }) =>
    t.plural(p.count, { zero: 'No tasks', one: `${t.number(p.count)} task`, other: `${t.number(p.count)} tasks` }),
});
```

Rules:

- A catalog file only imports types. Helpers come in as the argument (`plural`, `number`, `date`, `list`, `compare`).
  A run-time import could make the page wait forever for its own catalog.
- Marks are named: `'<muted>in</muted> <ref/>'`, rendered with `<RichMessage text={...} marks={...} />` from
  `@physalis/ui`. Never put text typed by people into a message with marks: give it a mark of its own.
- Outside messages, `intl` gives numbers, dates, lists and ordering in the active language.
- A file that imports `@physalis/i18n` may not write text of its own (lint rule `physalis/no-loose-text`).
- The language changes with `setLocale(locale)`, which reloads the page.
- Tests run in English; `forceLocale` from `@physalis/i18n/testing` changes it before the package is imported.

## Adding a language

1. Create `src/<tag>/` with an `index.ts` and the area files you translated.
2. Register it in `LOCALES` (`src/locales.ts`): its name in the language itself, the `Intl` tag and `complete`.
3. Start with `complete: false`: the `index.ts` exports a `PartialMessages` and whatever is missing shows in English.
   With `complete: true`, the compiler and the parity test require every message.

```ts
// src/es/index.ts
import type { PartialMessages } from '../messages.ts';

export default (): PartialMessages => ({ common: { goToMyWork: 'Ir a Mi trabajo' } });
```
