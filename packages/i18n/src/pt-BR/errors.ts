import type { Messages } from '../messages.ts';

export default (): Messages['errors'] => ({
  unauthenticated: 'A sessão não é válida.',
  forbidden: 'Sem permissão para este pedido.',
  notFound: 'O item não existe ou não é deste workspace.',
  conflict: 'O pedido conflita com o estado atual.',
  validation: 'O pedido tem campos inválidos.',
  rateLimited: 'Muitos pedidos seguidos.',
  rejected: 'A API recusou o pedido.',
  unavailable: 'A API não respondeu.',
  invalidResponse: 'A resposta da API não segue o contrato.',

  parentGone: 'A tarefa-mãe não existe mais.',
  parentOutsideList: 'A tarefa-mãe precisa estar na mesma lista.',
  parentIsSubtask: (p) => `${p.ref} já é subtarefa: uma subtarefa não tem subtarefas.`,
  parentIsSelf: 'Uma tarefa não pode ser mãe dela mesma.',
  taskHasSubtasks: (p) => `${p.ref} tem subtarefas: promova ou mova as dela antes.`,
  alreadyRoot: (p) => `${p.ref} já é uma tarefa da lista.`,
  taskChangedWhileChoosing: (p) => `${p.ref} mudou enquanto você escolhia. Abra a tarefa e tente de novo.`,
  taskGone: 'A tarefa não existe mais.',
});
