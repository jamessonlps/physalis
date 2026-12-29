import type { MessageTools } from '../tools.ts';

export default (t: MessageTools) => ({
  title: 'Obsidian import',
  notesInVault: (p: { count: number }) => `${t.number(p.count)} ${t.plural(p.count, { one: 'note in the vault', other: 'notes in the vault' })}`,
  description: 'Notes from your vault become docs and tasks. Each item keeps where it came from: the vault and the note path.',
  loading: 'Loading the import',
  errorTitle: "The import didn't load",
  errorDescription: 'Nothing was changed. Try again; if this keeps happening, reload the page.',
  emptyTitle: 'No import yet',
  emptyDescription:
    'Ask Claude Code or Codex to read your vault with a connection that can create tasks and docs. Each imported note keeps its source path.',
  createConnection: 'Create a connection',
  notesNotImported: (p: { count: number }) =>
    `${t.number(p.count)} ${t.plural(p.count, { one: "note wasn't imported", other: "notes weren't imported" })}`,
  notesNotImportedBody: 'The rest of the import went on. The failed notes stay only in the vault; nothing was changed in them.',
  retryAll: 'Retry all',
  failuresSection: 'Failures',
  importedSection: 'Imported notes',
  importedHint: 'Open the item to see the text; the path under the title is its source.',
  noneImportedYet: 'No notes imported yet.',
  unresolvedSection: 'Unresolved links',
  unresolvedHint: '[[...]] links that do not point to any imported note.',

  progressAria: 'Import progress',
  agentImporting: 'is importing the vault <vault/> through connection <session/>',
  processedAria: (p: { done: string; total: string }) => `${p.done} of ${p.total} notes processed`,
  importing: (p: { done: string; total: string }) => `Importing: ${p.done} of ${p.total} notes`,
  finishedOn: (p: { when: string }) => `Finished on ${p.when}`,
  importedCount: (p: { count: number }) => `${t.number(p.count)} imported`,
  failedCount: (p: { count: number }) => `${t.number(p.count)} failed`,
  unresolvedLinksCount: (p: { count: number }) =>
    `${t.number(p.count)} ${t.plural(p.count, { one: 'unresolved link', other: 'unresolved links' })}`,

  failedNote: (p: { error: string }) => `${p.error} The note stays only in the vault.`,
  noteLocation: (p: { kind: 'task' | 'doc'; location: string }) => `${p.kind === 'task' ? 'Task' : 'Doc'} in ${p.location}`,
  tagList: (p: { tags: string }) => `· ${p.tags}`,
  linkFrom: 'in <title/>',
  similarTo: 'Similar to <item/>. AI can organize this later.',
  noSimilar: 'No similar item was imported.',

  importedAria: (p: { vault: string; path: string; date: string }) => `Imported from Obsidian: ${p.vault}/${p.path}, on ${p.date}`,
  originLabel: 'Source in Obsidian: ',
  vaultLabel: 'Obsidian, vault <vault/>',
  vaultImported: (p: { vault: string; date: string }) => `Obsidian, vault ${p.vault}, imported on ${p.date}`,

  noteImported: 'Note imported',
  notesImported: (p: { count: number }) => `${t.number(p.count)} notes imported`,
  noneImported: 'No notes were imported',
  sameReasonEachFailure: 'The reason for each failure is still the same.',
  noteNotImportedTitle: "The note wasn't imported",
  stillSameReason: 'The reason is still the same. The note stays only in the vault.',
  seeFailures: 'See the reason under Failures.',
  partialRetryTitle: (p: { imported: number; failed: number }) =>
    `${t.number(p.imported)} imported, ${t.number(p.failed)} still failing`,

  errDocTooLarge: 'The note is over the 1 MB limit per doc.',
  errDescriptionTooLarge: 'The description is over the limit of 50,000 characters.',
  errInvalidFrontmatter: 'The frontmatter is not valid YAML.',
  errUnreadable: "The note couldn't be read.",
  errLocationNotFound: 'The destination no longer exists.',
  errInvalidNote: 'The note has a value that Physalis does not accept.',
  errQuotaExhausted: 'The old session limit ran out before this note.',
  errRetryFailed: "Couldn't import the note right now.",
  errOther: 'The note was not imported.',
});
