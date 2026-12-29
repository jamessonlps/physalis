import type { MessageTools } from '../tools.ts';

export default (t: MessageTools) => ({
  language: 'Language',

  retryShortly: 'Try again shortly.',
  retryIn: (p: { minutes: number }) =>
    t.plural(p.minutes, { one: `Try again in ${t.number(p.minutes)} minute.`, other: `Try again in ${t.number(p.minutes)} minutes.` }),
  tooManyPasswordShortly: 'Too many attempts with the current password. Try again shortly.',
  tooManyPasswordIn: (p: { minutes: number }) =>
    t.plural(p.minutes, {
      one: `Too many attempts with the current password. Try again in ${t.number(p.minutes)} minute.`,
      other: `Too many attempts with the current password. Try again in ${t.number(p.minutes)} minutes.`,
    }),
  wrongCurrentPassword: 'The current password is wrong. Nothing was changed.',
  emailTaken: 'An account with this email already exists.',
  emailFormat: 'Enter the full email address, such as you@example.com.',
  passwordNeededForEmail: 'To change the email, enter the password you use today.',
  profileNoResponse: "Your profile wasn't saved: the server didn't respond. Try again.",
  profileNotSavedCheck: "Your profile wasn't saved. Check the fields and try again.",
  nameLength: 'Enter the name you want to be called, up to 200 characters.',
  nameRequired: 'Enter the name you want to be called.',
  passwordLength: 'Use 12 to 1024 characters; a short phrase works well.',
  workspaceNameLength: 'Give the workspace a name, up to 200 characters.',
  timeZoneRefused: 'Pick a time zone from the list and try again.',

  profileTitle: 'Profile',
  profileDescription: 'Your name, the email you sign in with, and your time zone.',
  screenDescription: 'Who you are in Physalis and how you sign in.',
  nameLabel: 'Name',
  nameHelp: "Shows on tasks and in history, next to the agents' writes.",
  emailLabel: 'Email',
  emailHelp: 'Used to sign in.',
  currentPasswordLabel: 'Current password',
  currentPasswordHelp: 'To change the email, confirm the password you use today.',
  timeZoneLabel: 'Time zone',
  timeZoneHelp: 'Sets what today is and when a task becomes overdue.',
  saveProfile: 'Save profile',

  passwordTitle: 'Password',
  passwordDescription:
    "Changing the password ends your other sign-in sessions, revokes the agents' connections, and ends the open work periods.",
  passwordCurrentRequired: 'Enter the password you use today.',
  passwordMinimumError: (p: { min: number }) => `Use ${t.number(p.min)} characters or more.`,
  passwordMinimumHelp: (p: { min: number }) => `${t.number(p.min)} characters or more.`,
  passwordSameAsCurrent: 'The new password must be different from the current one.',
  passwordsDontMatch: "The two new passwords don't match.",
  newPasswordLabel: 'New password',
  repeatNewPasswordLabel: 'Repeat the new password',
  changePassword: 'Change password',

  loadingAccount: 'Loading account',
  loadFailedTitle: "The account didn't load",
  loadFailedDescription: 'Nothing was changed. Try again; if this keeps happening, reload the page.',

  profileSaved: 'Profile saved',
  profileNotSaved: "The profile wasn't saved",
  passwordChanged: 'Password changed',
  passwordChangedDescription:
    "The other sign-in sessions ended, the agents' connections were revoked, and the open work periods ended.",
  passwordNotChanged: "The password wasn't changed",
  passwordNoResponse: "The server didn't respond. Try again.",

  tzBrasilia: 'Brasília (São Paulo, Rio, Belo Horizonte)',
  tzAmazonas: 'Amazonas (Manaus)',
  tzMatoGrosso: 'Mato Grosso (Cuiabá)',
  tzAcre: 'Acre (Rio Branco)',
  tzNoronha: 'Fernando de Noronha',
  tzLisbon: 'Lisbon',

  appearanceDescription: 'How Physalis looks in this browser.',
  themeTitle: 'Theme',
  themeNote: 'The change applies right away and is saved only in this browser.',
  themeLight: 'Light',
  themeLightHelp: 'Near-white paper and dark ink, for the day.',
  themeDark: 'Dark',
  themeDarkHelp: 'Paper at night, with the same contrast to read for hours.',
  themeSystem: 'Match system',
  themeSystemHelp: "Follows the computer's light or dark and changes with it.",
});
