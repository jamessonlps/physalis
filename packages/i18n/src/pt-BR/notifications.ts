import type { Messages } from '../messages.ts';
import type { MessageTools } from '../tools.ts';

export default (t: MessageTools): Messages['notifications'] => ({
  title: 'Notificações',
  unreadCount: (p) => `${String(p.count)} ${t.plural(p.count, { zero: 'não lidas', one: 'não lida', other: 'não lidas' })}`,
  allRead: 'Tudo lido',
  markAllRead: 'Marcar todas como lidas',
  markRead: 'Marcar como lida',
  unreadLabel: 'Não lida',
  listLabel: 'Lembretes disparados',
  sentAt: (p) => `Lembrete enviado ${p.when}`,
  recoveredSameDay: (p) => `Recuperado: era para as ${p.time}`,
  recoveredOtherDay: (p) => `Recuperado: era para ${p.date}`,
  recoveredTitle: (p) =>
    `${String(p.count)} ${t.plural(p.count, { zero: 'lembretes foram recuperados', one: 'lembrete foi recuperado', other: 'lembretes foram recuperados' })} depois de o notebook acordar`,
  recoveredBody: (p) =>
    t.plural(p.count, {
      one: 'O notebook estava suspenso quando ele devia avisar. Nada se perdeu: o aviso saiu na hora em que o Physalis voltou, e a hora original aparece em cada item.',
      other:
        'O notebook estava suspenso quando eles deviam avisar. Nada se perdeu: os avisos saíram na hora em que o Physalis voltou, e a hora original aparece em cada item.',
    }),
  loading: 'Carregando notificações',
  errorTitle: 'As notificações não carregaram',
  errorDescription: 'Nada foi alterado e os lembretes continuam agendados. Tente de novo.',
  emptyTitle: 'Nenhuma notificação',
  emptyDescription: 'Os lembretes que você criar nas tarefas aparecem aqui quando dispararem.',
  loadMore: 'Carregar mais notificações',
  loadMoreErrorTitle: 'As próximas notificações não carregaram',
  loadMoreErrorDescription: 'As que já estão aqui continuam valendo. Nada foi alterado.',
  markFailedTitle: 'A notificação não foi marcada como lida',
  markAllFailedTitle: 'As notificações não foram marcadas como lidas',
  notificationGone: 'A notificação não existe mais.',
  workspaceGone: 'O workspace não existe mais.',
});
