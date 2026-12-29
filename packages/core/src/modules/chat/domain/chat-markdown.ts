import { docActionExportLine } from './chat-doc-actions.ts';
import { docEditExportLine } from './chat-doc-edits.ts';
import { structureActionExportLine } from './chat-structure-actions.ts';
import { type ChatErrorCode, type ChatMessageOutput, type ChatProposalOutcome, type ChatTaskEdit, type ChatTaskProposalOutput, type Locale } from '@physalis/contracts';

export type ChatModelLabel = (provider: string, model: string) => string;

export interface ChatMarkdownInput {
  readonly title: string;
  readonly timeZone: string;
  readonly locale: Locale;
  readonly messages: readonly ChatMessageOutput[];
  readonly modelLabel?: ChatModelLabel;
}

interface MarkdownTexts {
  readonly failure: Readonly<Record<ChatErrorCode, string>>;
  readonly questionCount: (count: number) => string;
  readonly started: (date: string, count: string) => string;
  readonly questionHeading: (date: string, time: string) => string;
  readonly answerHeading: string;
  readonly contextLabel: string;
  readonly toolsLabel: string;
  readonly toolFailed: string;
  readonly proposalHeading: string;
  readonly proposalPending: string;
  readonly proposalDiscarded: string;
  readonly proposalSuperseded: string;
  readonly proposalCreated: (refs: string) => string;
  readonly filesLabel: string;
  readonly editHeading: string;
  readonly editUndone: string;
  readonly stopped: string;
  readonly streaming: string;
  readonly failed: (reason: string) => string;
  readonly fallbackSlug: string;
}

const MARKDOWN_TEXT: Readonly<Record<Locale, MarkdownTexts>> = {
  en: {
    failure: {
      provider_auth: 'the provider rejected the key',
      provider_rate_limit: 'the provider rate-limited requests',
      provider_unavailable: 'the provider was unavailable',
      timeout: 'the provider took too long',
      provider_error: 'the provider returned an error',
      ai_daily_limit: 'the daily spending limit was reached',
      ai_too_many_calls: 'there were too many requests at the same time',
      ai_policy_local_only: 'the Local only policy changed during the conversation',
      interrupted: 'the response was cut off',
      internal: 'unexpected error',
    },
    questionCount: (count) => (count === 0 ? 'no questions' : count === 1 ? '1 question' : `${String(count)} questions`),
    started: (date, count) => `Started on ${date} · ${count}`,
    questionHeading: (date, time) => `## Question (${date} ${time})`,
    answerHeading: '### Response',
    contextLabel: 'Context',
    toolsLabel: 'Tools used',
    toolFailed: ' (failed)',
    proposalHeading: '**Task proposal:**',
    proposalPending: 'Pending',
    proposalDiscarded: 'Discarded',
    proposalSuperseded: 'Replaced by a newer proposal',
    proposalCreated: (refs) => `Created: ${refs}`,
    filesLabel: 'files',
    editHeading: '**Brain edit:**',
    editUndone: ' (undone)',
    stopped: '_Response stopped: the text may be incomplete._',
    streaming: '_Response still in progress: the text may be incomplete._',
    failed: (reason) => `_Response failed: ${reason}._`,
    fallbackSlug: 'conversation',
  },
  'pt-BR': {
    failure: {
      provider_auth: 'o provedor recusou a chave',
      provider_rate_limit: 'o provedor limitou as chamadas',
      provider_unavailable: 'o provedor estava fora do ar',
      timeout: 'o provedor demorou demais',
      provider_error: 'o provedor devolveu um erro',
      ai_daily_limit: 'o teto de gasto do dia foi atingido',
      ai_too_many_calls: 'havia chamadas demais ao mesmo tempo',
      ai_policy_local_only: 'a política Só local mudou no meio da conversa',
      interrupted: 'a resposta ficou sem fim',
      internal: 'erro inesperado',
    },
    questionCount: (count) => (count === 0 ? 'nenhuma pergunta' : count === 1 ? '1 pergunta' : `${String(count)} perguntas`),
    started: (date, count) => `Iniciada em ${date} · ${count}`,
    questionHeading: (date, time) => `## Pergunta (${date} ${time})`,
    answerHeading: '### Resposta',
    contextLabel: 'Contexto',
    toolsLabel: 'Ferramentas usadas',
    toolFailed: ' (falhou)',
    proposalHeading: '**Proposta de tarefas:**',
    proposalPending: 'Pendente',
    proposalDiscarded: 'Descartada',
    proposalSuperseded: 'Substituída por uma proposta mais nova',
    proposalCreated: (refs) => `Criadas: ${refs}`,
    filesLabel: 'arquivos',
    editHeading: '**Edição do Brain:**',
    editUndone: ' (desfeita)',
    stopped: '_Resposta interrompida: o texto pode estar incompleto._',
    streaming: '_Resposta ainda em andamento: o texto pode estar incompleto._',
    failed: (reason) => `_Resposta com falha: ${reason}._`,
    fallbackSlug: 'conversa',
  },
};

const SOURCE_BLOCK_MARK = /<\s*\/?\s*(?:source|fonte)\b[^>\n]*>?/giu;

export function withoutSourceMarks(text: string): string {
  return text.replace(SOURCE_BLOCK_MARK, '');
}

interface Moment {
  readonly date: string;
  readonly time: string;
}

function momentOf(instant: Date, timeZone: string, locale: Locale): Moment {
  if (locale === 'pt-BR') {
    const formatted = new Intl.DateTimeFormat('pt-BR', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(instant);
    const values = new Map(formatted.map((candidate) => [candidate.type, candidate.value]));
    const part = (type: Intl.DateTimeFormatPartTypes): string => String(values.get(type));
    return { date: `${part('day')}/${part('month')}/${part('year')}`, time: `${part('hour')}:${part('minute')}` };
  }
  const date = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'short', day: 'numeric' }).format(instant);
  const time = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit', hour12: true }).format(instant);
  return { date, time };
}

function isoDateOf(instant: Date, timeZone: string): string {
  const formatted = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(instant);
  const values = new Map(formatted.map((candidate) => [candidate.type, candidate.value]));
  const part = (type: Intl.DateTimeFormatPartTypes): string => String(values.get(type));
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function plain(text: string): string {
  return text.replace(/[\\*_]/g, (character) => `\\${character}`);
}

function questionCount(messages: readonly ChatMessageOutput[], texts: MarkdownTexts): string {
  return texts.questionCount(messages.filter((message) => message.role === 'user').length);
}

function outcomeText(outcome: ChatProposalOutcome | null, texts: MarkdownTexts): string {
  if (outcome === null) return texts.proposalPending;
  if (outcome.state === 'discarded') return texts.proposalDiscarded;
  if (outcome.state === 'superseded') return texts.proposalSuperseded;
  return texts.proposalCreated(outcome.tasks.map((task) => task.ref).join(', '));
}

function proposedLine(task: ChatTaskProposalOutput['tasks'][number], texts: MarkdownTexts): string {
  const files = task.files.map((file) => `${file.ref} ${plain(file.name)}`).join(', ');
  return files === '' ? `- ${task.title}` : `- ${task.title} (${texts.filesLabel}: ${files})`;
}

function proposalLines(proposal: ChatTaskProposalOutput, texts: MarkdownTexts): string[] {
  const items = proposal.outcome?.state === 'accepted' ? proposal.outcome.tasks.map((task) => `- ${task.ref} — ${task.title}`) : proposal.tasks.map((task) => proposedLine(task, texts));
  return [`${texts.proposalHeading} ${outcomeText(proposal.outcome, texts)}`, ...items];
}

function editLines(edit: ChatTaskEdit, texts: MarkdownTexts): string[] {
  const state = edit.state === 'undone' ? texts.editUndone : '';
  return [`${texts.editHeading} ${edit.ref} — ${edit.title}${state}`, ...edit.changes.map((change) => `- ${change.label}: ${change.before} → ${change.after}`)];
}

function stateLine(message: ChatMessageOutput, texts: MarkdownTexts): string | null {
  if (message.status === 'stopped') return texts.stopped;
  if (message.status === 'streaming') return texts.streaming;
  if (message.status !== 'failed') return null;
  const reason = message.errorCode === undefined ? texts.failure.internal : texts.failure[message.errorCode];
  return texts.failed(reason);
}

function questionBlock(message: ChatMessageOutput, timeZone: string, locale: Locale, texts: MarkdownTexts): string[] {
  const moment = momentOf(new Date(message.createdAt), timeZone, locale);
  const context = message.context ?? [];
  return [
    texts.questionHeading(moment.date, moment.time),
    withoutSourceMarks(message.markdown),
    ...(context.length === 0 ? [] : [`_${texts.contextLabel}: ${context.map((item) => plain(item.label)).join('; ')}_`]),
  ];
}

function answerBlock(message: ChatMessageOutput, modelLabel: ChatModelLabel, locale: Locale, texts: MarkdownTexts): string[] {
  const who = message.provider === undefined || message.model === undefined ? '' : ` — ${modelLabel(message.provider, message.model)}`;
  const state = stateLine(message, texts);
  const text = withoutSourceMarks(message.markdown);
  const tools = message.toolCalls ?? [];
  const citations = message.citations ?? [];
  return [
    `${texts.answerHeading}${who}`,
    ...(state === null ? [] : [state]),
    ...(text.trim() === '' ? [] : [text]),
    ...(tools.length === 0 ? [] : [`_${texts.toolsLabel}: ${tools.map((call) => `${plain(call.label)}${call.status === 'failed' ? texts.toolFailed : ''}`).join('; ')}_`]),
    ...(citations.length === 0 ? [] : [citations.map((citation) => `[${String(citation.n)}]: ${citation.ref} — ${citation.title}`).join('\n')]),
    ...(message.proposal === undefined ? [] : [proposalLines(message.proposal, texts).join('\n')]),
    ...(message.edits ?? []).map((edit) => editLines(edit, texts).join('\n')),
    ...(message.docActions ?? []).map((action) => docActionExportLine(action, locale)),
    ...(message.structureActions ?? []).map((action) => structureActionExportLine(action, locale)),
    ...(message.docEdits ?? []).map((edit) => docEditExportLine(edit, locale)),
  ];
}

const DEFAULT_LABEL: ChatModelLabel = (provider, model) => `${provider} ${model}`;

export function chatMarkdown(input: ChatMarkdownInput): string {
  const { locale } = input;
  const texts = MARKDOWN_TEXT[locale];
  const modelLabel = input.modelLabel ?? DEFAULT_LABEL;
  const first = input.messages[0];
  const started = first === undefined ? null : momentOf(new Date(first.createdAt), input.timeZone, locale).date;
  const summary = started === null ? questionCount(input.messages, texts) : texts.started(started, questionCount(input.messages, texts));
  const blocks = input.messages.flatMap((message) => (message.role === 'user' ? questionBlock(message, input.timeZone, locale, texts) : answerBlock(message, modelLabel, locale, texts)));
  return `${[`# ${input.title}`, summary, ...blocks].join('\n\n')}\n`;
}

export const CHAT_EXPORT_NAME_MAX = 60;

export function chatFileSlug(title: string, locale: Locale): string {
  const slug = title
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, CHAT_EXPORT_NAME_MAX)
    .replace(/-+$/g, '');
  return slug === '' ? MARKDOWN_TEXT[locale].fallbackSlug : slug;
}

export function chatExportNames(title: string, startedAt: Date, timeZone: string, locale: Locale): { readonly fileName: string; readonly displayName: string } {
  const suffix = `-${isoDateOf(startedAt, timeZone)}.md`;
  return { fileName: `${chatFileSlug(title, locale)}${suffix}`, displayName: `${title}${suffix}` };
}
