import type { Messages } from '../messages.ts';
import type { MessageTools } from '../tools.ts';

export default (t: MessageTools): Messages['imports'] => ({
  title: 'Importação do Obsidian',
  notesInVault: (p) => `${String(p.count)} ${t.plural(p.count, { zero: 'notas no vault', one: 'nota no vault', other: 'notas no vault' })}`,
  description: 'Notas do seu vault viram docs e tarefas. Cada item guarda de onde veio: o vault e o caminho da nota.',
  loading: 'Carregando a importação',
  errorTitle: 'A importação não carregou',
  errorDescription: 'Nada foi alterado. Tente de novo; se continuar, recarregue a página.',
  emptyTitle: 'Nenhuma importação ainda',
  emptyDescription:
    'Peça ao Claude Code ou ao Codex para ler o seu vault com uma conexão que pode criar tarefas e docs. Cada nota importada guarda o caminho de origem.',
  createConnection: 'Criar uma conexão',
  notesNotImported: (p) =>
    `${String(p.count)} ${t.plural(p.count, { zero: 'notas não foram importadas', one: 'nota não foi importada', other: 'notas não foram importadas' })}`,
  notesNotImportedBody: 'O resto da importação seguiu. As notas com falha continuam só no vault; nada foi alterado nelas.',
  retryAll: 'Tentar de novo todas',
  failuresSection: 'Falhas',
  importedSection: 'Notas importadas',
  importedHint: 'Abra o item para ver o texto; o caminho abaixo do título é a origem.',
  noneImportedYet: 'Nenhuma nota importada até agora.',
  unresolvedSection: 'Links sem destino',
  unresolvedHint: 'Links [[...]] que não apontam para nenhuma nota importada.',

  progressAria: 'Andamento da importação',
  agentImporting: 'importa o vault <vault/> pela conexão <session/>',
  processedAria: (p) => `${p.done} de ${p.total} notas processadas`,
  importing: (p) => `Importando: ${p.done} de ${p.total} notas`,
  finishedOn: (p) => `Concluída em ${p.when}`,
  importedCount: (p) => `${String(p.count)} ${t.plural(p.count, { zero: 'importadas', one: 'importada', other: 'importadas' })}`,
  failedCount: (p) => `${String(p.count)} ${t.plural(p.count, { zero: 'falharam', one: 'falhou', other: 'falharam' })}`,
  unresolvedLinksCount: (p) => `${String(p.count)} ${t.plural(p.count, { zero: 'links sem destino', one: 'link sem destino', other: 'links sem destino' })}`,

  failedNote: (p) => `${p.error} A nota continua só no vault.`,
  noteLocation: (p) => `${p.kind === 'task' ? 'Tarefa' : 'Doc'} em ${p.location}`,
  tagList: (p) => `· ${p.tags}`,
  linkFrom: 'em <title/>',
  similarTo: 'Parecido com <item/>. A IA pode organizar isso depois.',
  noSimilar: 'Nenhum item parecido foi importado.',

  importedAria: (p) => `Importado do Obsidian: ${p.vault}/${p.path}, em ${p.date}`,
  originLabel: 'Origem no Obsidian: ',
  vaultLabel: 'Obsidian, vault <vault/>',
  vaultImported: (p) => `Obsidian, vault ${p.vault}, importado em ${p.date}`,

  noteImported: 'Nota importada',
  notesImported: (p) => `${String(p.count)} notas importadas`,
  noneImported: 'Nenhuma nota foi importada',
  sameReasonEachFailure: 'O motivo de cada falha continua o mesmo.',
  noteNotImportedTitle: 'A nota não foi importada',
  stillSameReason: 'O motivo continua o mesmo. A nota segue só no vault.',
  seeFailures: 'Veja o motivo em Falhas.',
  partialRetryTitle: (p) =>
    `${String(p.imported)} ${t.plural(p.imported, { zero: 'importadas', one: 'importada', other: 'importadas' })}, ${String(p.failed)} ainda com falha`,

  errDocTooLarge: 'A nota passa do limite de 1 MB por doc.',
  errDescriptionTooLarge: 'A descrição passa do limite de 50.000 caracteres.',
  errInvalidFrontmatter: 'O frontmatter não é um YAML válido.',
  errUnreadable: 'A nota não pôde ser lida.',
  errLocationNotFound: 'O lugar de destino não existe mais.',
  errInvalidNote: 'A nota tem um valor que o Physalis não aceita.',
  errQuotaExhausted: 'O limite da sessão antiga acabou antes desta nota.',
  errRetryFailed: 'Não foi possível importar a nota agora.',
  errOther: 'A nota não foi importada.',
});
