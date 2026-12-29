import type { Messages } from '../messages.ts';
import type { MessageTools } from '../tools.ts';

export default (t: MessageTools): Messages['account'] => ({
  language: 'Idioma',

  retryShortly: 'Tente de novo daqui a pouco.',
  retryIn: (p) => t.plural(p.minutes, { one: `Tente de novo em ${String(p.minutes)} minuto.`, other: `Tente de novo em ${String(p.minutes)} minutos.` }),
  tooManyPasswordShortly: 'Muitas tentativas com a senha atual. Tente de novo daqui a pouco.',
  tooManyPasswordIn: (p) =>
    t.plural(p.minutes, {
      one: `Muitas tentativas com a senha atual. Tente de novo em ${String(p.minutes)} minuto.`,
      other: `Muitas tentativas com a senha atual. Tente de novo em ${String(p.minutes)} minutos.`,
    }),
  wrongCurrentPassword: 'A senha atual não confere. Nada foi alterado.',
  emailTaken: 'Já existe uma conta com esse e-mail.',
  emailFormat: 'Escreva o e-mail completo, como voce@exemplo.com.',
  passwordNeededForEmail: 'Para trocar o e-mail, escreva a senha que você usa hoje.',
  profileNoResponse: 'O perfil não foi salvo: o servidor não respondeu. Tente de novo.',
  profileNotSavedCheck: 'O perfil não foi salvo. Confira os campos e tente de novo.',
  nameLength: 'Escreva como quer ser chamado, com até 200 caracteres.',
  nameRequired: 'Escreva como quer ser chamado.',
  passwordLength: 'Use de 12 a 1024 caracteres; uma frase curta funciona bem.',
  workspaceNameLength: 'Dê um nome ao workspace, com até 200 caracteres.',
  timeZoneRefused: 'Escolha um fuso horário da lista e tente de novo.',

  profileTitle: 'Perfil',
  profileDescription: 'Seu nome, o e-mail com que você entra e o seu fuso horário.',
  screenDescription: 'Quem você é no Physalis e como você entra.',
  nameLabel: 'Nome',
  nameHelp: 'Aparece nas tarefas e no histórico, ao lado das escritas dos agentes.',
  emailLabel: 'E-mail',
  emailHelp: 'Usado para entrar.',
  currentPasswordLabel: 'Senha atual',
  currentPasswordHelp: 'Para trocar o e-mail, confirme a senha que você usa hoje.',
  timeZoneLabel: 'Fuso horário',
  timeZoneHelp: 'Define o que é hoje e quando uma tarefa fica atrasada.',
  saveProfile: 'Salvar perfil',

  passwordTitle: 'Senha',
  passwordDescription:
    'Trocar a senha encerra as outras sessões de login, revoga as conexões dos agentes e encerra os períodos de trabalho abertos.',
  passwordCurrentRequired: 'Escreva a senha que você usa hoje.',
  passwordMinimumError: (p) => `Use ${String(p.min)} caracteres ou mais.`,
  passwordMinimumHelp: (p) => `${String(p.min)} caracteres ou mais.`,
  passwordSameAsCurrent: 'A senha nova precisa ser diferente da atual.',
  passwordsDontMatch: 'As duas senhas novas não são iguais.',
  newPasswordLabel: 'Senha nova',
  repeatNewPasswordLabel: 'Repita a senha nova',
  changePassword: 'Trocar senha',

  loadingAccount: 'Carregando a conta',
  loadFailedTitle: 'A conta não carregou',
  loadFailedDescription: 'Nada foi alterado. Tente de novo; se continuar, recarregue a página.',

  profileSaved: 'Perfil salvo',
  profileNotSaved: 'O perfil não foi salvo',
  passwordChanged: 'Senha trocada',
  passwordChangedDescription:
    'As outras sessões de login foram encerradas, as conexões dos agentes foram revogadas e os períodos de trabalho abertos terminaram.',
  passwordNotChanged: 'A senha não foi trocada',
  passwordNoResponse: 'O servidor não respondeu. Tente de novo.',

  tzBrasilia: 'Brasília (São Paulo, Rio, BH)',
  tzAmazonas: 'Amazonas (Manaus)',
  tzMatoGrosso: 'Mato Grosso (Cuiabá)',
  tzAcre: 'Acre (Rio Branco)',
  tzNoronha: 'Fernando de Noronha',
  tzLisbon: 'Lisboa',

  appearanceDescription: 'Como o Physalis aparece neste navegador.',
  themeTitle: 'Tema',
  themeNote: 'A mudança vale na hora e fica guardada só neste navegador.',
  themeLight: 'Claro',
  themeLightHelp: 'Papel quase branco e tinta escura, para o dia.',
  themeDark: 'Escuro',
  themeDarkHelp: 'Papel à noite, com o mesmo contraste para ler por horas.',
  themeSystem: 'Igual ao sistema',
  themeSystemHelp: 'Segue o claro ou escuro do computador e muda junto com ele.',
});
