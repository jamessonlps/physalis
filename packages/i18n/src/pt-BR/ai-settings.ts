import type { Messages } from '../messages.ts';
import type { MessageTools } from '../tools.ts';

const traceNote = (traceId: string | null) => (traceId === null ? '' : ` Rastreio: ${traceId}`);

export default (t: MessageTools): Messages['aiSettings'] => ({
  description: 'Provedores de IA, o gasto de hoje, quais espaços ficam só neste computador e o que o Brain pode fazer no chat.',
  loadingStatus: 'Carregando as configurações de IA',
  failedTitle: 'As configurações de IA não carregaram',
  failedDescription: 'Nada foi alterado. Tente de novo; se continuar, confira se a API está no ar.',
  fakeTitle: 'O servidor está com provedores de teste',
  fakeDescription:
    'Eles dão respostas fixas, não as de um modelo de verdade. Para usar os provedores de verdade, tire <code>AI_PROVIDER=fake</code> do ambiente do servidor e reinicie.',
  secretsTitle: 'Falta a chave dos segredos',
  secretsDescription:
    'Para guardar chaves aqui, gere a chave dos segredos com <code>pnpm run prod:keys</code> e reinicie com <code>pnpm run prod:update</code>. Até lá não dá para cadastrar chaves; remover as que já existem continua possível.',

  providersTitle: 'Provedores e limites',
  providersHintEditable: 'A chave de cada provedor e o gasto de hoje',
  providersHintEnvironment: 'Vêm do ambiente do servidor',
  noProviderTitle: 'Nenhum provedor está configurado',
  noProviderEditable: 'Cadastre a chave de um provedor, ou o endereço do Ollama, no cartão dele. Sem isso, nenhuma função de IA funciona.',
  noProviderEnvironment:
    'Ponha a chave de um provedor, ou o endereço do Ollama, no ambiente do servidor e reinicie a API. Sem isso, nenhuma função de IA funciona.',
  providersList: 'Provedores de IA',
  limitsEditable: 'Os limites de gasto só mudam no ambiente do servidor: por aqui são só de leitura.',
  limitsReadOnly: 'Os limites e as chaves só mudam no ambiente do servidor: por aqui são só de leitura.',

  modelsTitle: 'Modelo das ações de IA',
  modelsHint: 'O que o Brain usa para responder',
  modelsIntro:
    'As ações de IA (escrever a descrição, sugerir subtarefas e filtrar por frase) e o modelo que o chat usa ao começar uma conversa seguem esta escolha. No chat, dá para trocar o modelo em cada conversa.',
  cloudLabel: 'Nuvem',
  localLabel: 'Local',
  modelsNote:
    'Nuvem manda o conteúdo para o provedor. Local roda neste computador, sem mandar nada para fora: é o que os espaços Só local podem usar.',
  saveModels: 'Salvar modelos',

  privacyTitle: 'Privacidade por espaço',
  privacyHint: 'O que pode sair deste computador',
  privacyIntro: 'Um espaço “só local” só conversa com provedores locais, como o Ollama.',
  noSpaces: 'Ainda não há espaços. Crie um espaço para escolher a privacidade dele.',
  spacesList: 'Privacidade dos espaços',
  allowCloudSpace: (p) => `Permitir a nuvem no espaço ${p.name}?`,
  allowCloudThisSpace: 'Permitir a nuvem neste espaço?',
  allowCloudText:
    'O conteúdo deste espaço volta a poder ir para provedores de nuvem e a aparecer para agentes externos pelo MCP. O que já foi enviado antes não é desfeito.',
  allow: 'Permitir',
  keepLocalOnly: 'Manter só local',
  localOnlyRow: 'Só local <muted>· <space/></muted>',
  localOnlyOn: 'O conteúdo deste espaço não vai para provedores de nuvem nem aparece para agentes externos pelo MCP.',
  localOnlyOff: 'Permitido: o conteúdo deste espaço pode ir para qualquer provedor disponível e aparecer para agentes externos.',
  saving: 'Salvando…',

  brainTitle: 'O que o Brain pode fazer',
  brainHint: 'As mudanças que o Brain faz no chat',
  brainIntro: 'Tudo o que o Brain faz aparece num cartão na conversa, com Desfazer. Desligue o que você prefere fazer sozinho.',
  brainList: 'O que o Brain pode fazer',
  abilityEditTasks: 'Editar tarefas',
  abilityEditTasksHelp: 'Mudar título, status, prazos, prioridade e responsável de uma tarefa que você pedir, e ligar um doc a ela ou desligá-lo.',
  abilityAttachFiles: 'Anexar arquivos a tarefas',
  abilityAttachFilesHelp: 'Ligar a uma tarefa um arquivo que já está no Physalis.',
  abilityEditDocs: 'Editar docs',
  abilityEditDocsHelp: 'Trocar trechos de um doc ou reescrevê-lo inteiro.',
  abilityArchiveDocs: 'Arquivar e excluir docs',
  abilityArchiveDocsHelp: 'Arquivar, mandar para a Lixeira e restaurar docs. Excluir de vez continua só com você.',
  abilityStructure: 'Criar e mover pastas, listas e docs',
  abilityStructureHelp:
    'Criar pastas e listas, mover pastas, listas e docs e reordenar espaços. Nunca mexe em espaços que ficam só neste computador.',

  availableNow: 'Disponível',
  budgetLabel: (p) => `Gasto de hoje: ${p.name}`,
  chatGroup: 'Conversa',
  searchGroup: 'Busca por significado',
  inFlight: (p) =>
    t.plural(p.count, {
      zero: `0 chamadas em andamento de até ${p.max} ao mesmo tempo`,
      one: `1 chamada em andamento de até ${p.max} ao mesmo tempo`,
      other: `${String(p.count)} chamadas em andamento de até ${p.max} ao mesmo tempo`,
    }),
  limitReached: 'O limite de hoje foi atingido. As chamadas a este provedor voltam à meia-noite.',
  noKey: 'Sem chave',
  noAddress: 'Sem endereço',
  keyUnreadable: 'A chave guardada não pode ser lida',
  keyUnreadableHint: 'Cadastre a chave de novo ou remova a guardada.',
  addressUnreadable: 'O endereço guardado não pode ser lido',
  addressUnreadableHint: 'Cadastre o endereço de novo ou remova o guardado.',
  keyFromEnvironment: 'Chave do ambiente do servidor',
  addressFromEnvironment: 'Endereço do ambiente do servidor',
  keySaved: 'Chave cadastrada',
  keySavedOn: (p) => `Chave cadastrada em ${p.date}`,
  addressSaved: 'Endereço cadastrado',
  addressSavedOn: (p) => `Endereço cadastrado em ${p.date}`,
  addKey: 'Cadastrar chave',
  addAddress: 'Cadastrar endereço',
  replaceKey: 'Trocar chave',
  replaceAddress: 'Trocar endereço',
  removeKey: 'Remover chave',
  removeAddress: 'Remover endereço',
  keepKey: 'Manter chave',
  keepAddress: 'Manter endereço',
  removeKeyTitle: (p) => `Remover a chave de ${p.name}?`,
  removeAddressTitle: (p) => `Remover o endereço do ${p.name}?`,
  removeKeyText: (p) =>
    `A chave guardada de ${p.name} é apagada. Se o ambiente do servidor tiver uma chave para este provedor, o app volta a usá-la; se não, ${p.name} fica indisponível até você cadastrar outra.`,
  removeAddressText: (p) =>
    `O endereço guardado do ${p.name} é apagado. Se o ambiente do servidor tiver um endereço, o app volta a usá-lo; se não, o ${p.name} fica indisponível até você cadastrar outro.`,
  keyFieldLabel: (p) => `Chave de ${p.name}`,
  addressFieldLabel: 'Endereço do Ollama',
  keyFieldHelp: 'Cole a chave que o provedor deu a você. Ela é guardada cifrada e não aparece de novo.',
  addressFieldHelp:
    'Exemplo: http://host.docker.internal:11434. O Ollama roda no seu computador, fora do app: use um endereço que o app alcance.',
  placeholderOllama: 'http://host.docker.internal:11434',

  modelSourceNone: 'Nenhum modelo definido: sem ele, esta opção das ações de IA não funciona.',
  modelSourceDefault: (p) => `Padrão: ${p.name}`,
  modelSourceWorkspace: (p) => `Em uso: ${p.name}, escolhido por você.`,
  modelSourceEnvironment: (p) => `Em uso: ${p.name}, o padrão do servidor.`,
  defaultModelLabel: 'Padrão do servidor',
  choiceUnavailable: (p) => `${p.label} · ${p.reason}`,
  unavailableNow: 'Indisponível agora',
  unavailableMissingKey: 'Falta a chave deste provedor',
  unavailableMissingUrl: 'Falta o endereço do Ollama',
  unavailableUnreadableKey: 'A chave guardada deste provedor não pode ser lida',
  unavailableUnknown: 'Este provedor não está disponível no servidor',
  budgetSummary: (p) => `${p.spent} de ${p.limit} hoje · ${p.calls} · volta à meia-noite`,
  callsCount: (p) =>
    t.plural(p.count, {
      zero: '0 chamadas',
      one: '1 chamada',
      other: `${String(p.count)} chamadas`,
    }),
  usdAmount: (p) => `US$ ${p.amount}`,

  helpTitle: 'Como funciona: IA',
  helpSummary: 'O Physalis conversa com um provedor de IA para o chat e as ações de IA. Você cadastra aqui a chave do provedor.',
  helpGetKeyTitle: 'Como conseguir uma chave',
  helpClaude: '<label>Claude:</label> entre em console.anthropic.com e crie a chave em API Keys.',
  helpOpenAI: '<label>OpenAI:</label> entre em platform.openai.com e crie a chave em API keys.',
  helpGemini: '<label>Gemini:</label> abra o Google AI Studio e use Get API key.',
  helpOllama: '<label>Ollama:</label> instale o Ollama no seu computador e deixe-o rodando. Aqui você informa o endereço dele, não uma chave.',
  helpStepsTitle: 'Passo a passo',
  helpStep1: 'Consiga a chave no site do provedor.',
  helpStep2: 'No cartão do provedor, clique em Cadastrar chave, cole a chave e clique em Salvar.',
  helpStep3: 'Escolha o modelo em Modelo das ações de IA. Sem escolher, vale o padrão do servidor.',
  helpCostTitle: 'Quanto custa',
  helpCostText:
    'Quem cobra é o provedor, por uso. O Physalis limita o gasto com um teto por dia para cada provedor, que aparece no cartão dele. O Ollama roda no seu computador e não cobra por uso.',
  helpStoredTitle: 'Onde a chave fica',
  helpStoredText: 'A chave fica cifrada no banco do Physalis e nunca é mostrada de novo. Para trocar, cadastre outra. Para apagar, use Remover chave.',
  helpLocalTitle: 'O que é Só local',
  helpLocalText:
    'É uma escolha de cada espaço: o conteúdo dele não vai para provedores de nuvem nem aparece para agentes externos pelo MCP. Só um provedor local, como o Ollama, conversa com ele. Ligue em Privacidade por espaço, mais abaixo nesta página.',
  helpBrainTitle: 'O que o Brain pode fazer',
  helpBrainText1:
    'No chat, o Brain pode editar tarefas, anexar arquivos a tarefas, editar docs, arquivar e mandar docs para a Lixeira, e criar e mover pastas, listas e docs. Cada mudança aparece num cartão na conversa, com Desfazer. Ele nunca exclui nada de vez, nunca cria nem move nada em espaços Só local e, com um provedor de nuvem, nem vê o que está neles.',
  helpBrainText2:
    'Em O que o Brain pode fazer, mais abaixo nesta página, você desliga cada grupo. Desligado, o Brain diz na conversa que isso está desligado aqui e não muda nada; o que ele já fez continua podendo ser desfeito.',

  failSecretsUnavailable:
    'Falta a chave dos segredos no servidor, então nada foi gravado. Gere-a com pnpm run prod:keys e reinicie o app.',
  failInvalidKey: 'A chave não parece válida. Ela não pode ter espaço e vai até 512 caracteres.',
  failInvalidUrl: 'O endereço precisa começar com http:// ou https://.',
  failModelUnavailable: 'O modelo escolhido não está disponível. Atualize a página e escolha de novo.',
  failWorkspaceNotFound: 'O workspace não foi encontrado. Nada foi alterado. Atualize a página e tente de novo.',
  failSaveKey: (p) => `Não foi possível gravar a chave. Nada foi alterado. Tente de novo.${traceNote(p.traceId)}`,
  failRemoveKey: (p) => `Não foi possível remover a chave. Nada foi alterado. Tente de novo.${traceNote(p.traceId)}`,
  failModels: (p) => `Não foi possível gravar o modelo. Nada foi alterado. Tente de novo.${traceNote(p.traceId)}`,
  failBrainAbility: (p) => `Não foi possível gravar o que o Brain pode fazer. Nada foi alterado. Tente de novo.${traceNote(p.traceId)}`,
  failSpaceNotFound: 'O espaço não foi encontrado. Nada foi alterado. Atualize a página e tente de novo.',
  failSpaceSave: (p) => `Não foi possível gravar a privacidade do espaço. Nada foi alterado. Tente de novo.${traceNote(p.traceId)}`,
});
