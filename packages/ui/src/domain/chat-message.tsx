import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { SquareIcon, TriangleAlertIcon } from 'lucide-react';
import { useCallback, type ReactNode } from 'react';

import {
  citationOfHref,
  linkCitations,
  type ChatCitation,
  type ChatFeedback,
  type ChatMessageData,
  type ChatProposalAcceptInput,
  type ChatProposalListOption,
  type ChatTaskItem,
} from '#lib/chat';
import { formatTime } from '#lib/format';
import { focusRing } from '#lib/styles';

import { ActorAvatar } from './actor-avatar';
import { AnswerActions } from './answer-actions';
import { Citation, CitationSources } from './citation';
import { CodeBlock } from './code-block';
import { ChatDocAction } from './chat-doc-action';
import { ChatDocEdit } from './chat-doc-edit';
import { ChatStructureAction } from './chat-structure-action';
import { ChatTaskEdit } from './chat-task-edit';
import { ChatTaskProposal } from './chat-task-proposal';
import { ContextChips } from './context-picker';
import { MarkdownText } from './markdown';
import { RefChip } from './ref-chip';
import { StatusGlyph } from './status-badge';
import { ToolCallTrace } from './tool-call-trace';

const ASSISTANT = { id: 'brain', name: 'Brain', kind: 'agent' } as const;

function ChatTaskList({ tasks, onOpenTask }: { tasks: ChatTaskItem[]; onOpenTask?: (ref: string) => void }) {
  return (
    <ul aria-label={m.chat.tasksInAnswer({ count: tasks.length })} className="border-t border-border">
      {tasks.map((task) => {
        const content = (
          <>
            <StatusGlyph group={task.statusGroup} />
            <RefChip code={task.ref} />
            <span className="min-w-0 flex-1 text-left text-sm text-pretty">{task.title}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{task.statusName}</span>
          </>
        );
        return (
          <li key={task.ref} className="border-b border-border">
            {onOpenTask ? (
              <button
                type="button"
                aria-label={m.chat.openItem({ ref: task.ref, title: task.title })}
                className={cn(
                  'flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-xs px-1 py-1.5 transition-colors duration-fast hover:bg-accent',
                  focusRing,
                )}
                onClick={() => {
                  onOpenTask(task.ref);
                }}
              >
                {content}
              </button>
            ) : (
              <div className="flex min-h-9 items-center gap-2 px-1 py-1.5">{content}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

interface ChatMessageProps {
  message: ChatMessageData;
  /** Opens the task panel; refs in the text and task lines are clickable. */
  onOpenTask?: (ref: string) => void;
  /** Opens the item of a citation. */
  onOpenCitation?: (citation: ChatCitation) => void;
  /** Copies the code of a block. */
  onCopyCode?: (code: string) => void;
  /** With onCopy and onRate, the full answer shows the actions. */
  onCopy?: () => void;
  onSaveAsDoc?: () => void;
  onSaveAsTask?: () => void;
  onRate?: (feedback: ChatFeedback | null) => void;
  /** Chooses a suggested next step; only the last answer shows the suggestions. */
  onFollowUp?: (text: string) => void;
  /** Shows the suggested next steps of this answer. */
  showFollowUps?: boolean;
  /** The lists where the person can create the tasks of this answer's proposal. */
  proposalListOptions?: ChatProposalListOption[];
  /** The id of the proposal being accepted or discarded now. */
  decidingProposalId?: string | null;
  /** The error message of the last attempt, by proposal id. */
  proposalErrors?: Readonly<Record<string, string>>;
  /** Without `onAcceptProposal` and `onDiscardProposal`, the proposal is read-only. */
  onAcceptProposal?: (messageId: string, proposalId: string, input: ChatProposalAcceptInput) => void;
  onDiscardProposal?: (messageId: string, proposalId: string) => void;
  /** The id of the edit being undone now. */
  undoingEditId?: string | null;
  /** The error message of the last undo attempt, by edit id. */
  editErrors?: Readonly<Record<string, string>>;
  /** Without `onUndoEdit`, the edit cards are read-only. */
  onUndoEdit?: (messageId: string, editId: string) => void;
  /** The id of the doc action being undone now. */
  undoingDocActionId?: string | null;
  /** The error message of the last undo attempt, by doc action id. */
  docActionErrors?: Readonly<Record<string, string>>;
  /** Without `onUndoDocAction`, the doc action cards are read-only. */
  onUndoDocAction?: (messageId: string, actionId: string) => void;
  /** The id of the Brain doc edit being undone now. */
  undoingDocEditId?: string | null;
  /** The error message of the last undo attempt, by doc edit id. */
  docEditErrors?: Readonly<Record<string, string>>;
  /** Without `onUndoDocEdit`, the doc edit cards are read-only. */
  onUndoDocEdit?: (messageId: string, editId: string) => void;
  /** The id of the structure action being undone now. */
  undoingStructureActionId?: string | null;
  /** The error message of the last undo attempt, by structure action id. */
  structureActionErrors?: Readonly<Record<string, string>>;
  /** Without `onUndoStructureAction`, the structure action cards are read-only. */
  onUndoStructureAction?: (messageId: string, actionId: string) => void;
  /** Reason form for a rating, open on mount (for stories). */
  defaultFeedbackOpen?: boolean;
  className?: string;
}

function ChatMessage({
  message,
  onOpenTask,
  onOpenCitation,
  onCopyCode,
  onCopy,
  onSaveAsDoc,
  onSaveAsTask,
  onRate,
  onFollowUp,
  showFollowUps = false,
  proposalListOptions,
  decidingProposalId = null,
  proposalErrors,
  onAcceptProposal,
  onDiscardProposal,
  undoingEditId = null,
  editErrors,
  onUndoEdit,
  undoingDocActionId = null,
  docActionErrors,
  onUndoDocAction,
  undoingDocEditId = null,
  docEditErrors,
  onUndoDocEdit,
  undoingStructureActionId = null,
  structureActionErrors,
  onUndoStructureAction,
  defaultFeedbackOpen = false,
  className,
}: ChatMessageProps) {
  const citations = message.citations;
  const proposal = message.proposal;
  const renderLink = useCallback(
    (href: string, label: ReactNode): ReactNode => {
      const n = citationOfHref(href);
      if (n === null) return undefined;
      const citation = citations?.find((item) => item.n === n);
      if (!citation) return label;
      return <Citation citation={citation} {...(onOpenCitation ? { onOpen: onOpenCitation } : {})} />;
    },
    [citations, onOpenCitation],
  );
  const renderCodeBlock = useCallback(
    (code: string, language: string | null): ReactNode => (
      <CodeBlock code={code} language={language} {...(onCopyCode ? { onCopy: onCopyCode } : {})} />
    ),
    [onCopyCode],
  );

  if (message.role === 'user') {
    return (
      <article data-slot="chat-message" data-role="user" aria-label={m.chat.you} className={cn('flex flex-col items-end gap-1.5', className)}>
        {message.context && message.context.length > 0 ? (
          <ContextChips items={message.context} className="justify-end" />
        ) : null}
        <div className="max-w-full rounded-lg bg-secondary px-3 py-2 text-base leading-relaxed whitespace-pre-wrap text-secondary-foreground">
          {message.markdown}
        </div>
      </article>
    );
  }

  const status = message.status ?? 'done';
  const streaming = status === 'streaming';
  const failed = status === 'failed';
  const markdown = citations && citations.length > 0 ? linkCitations(message.markdown, citations.map((item) => item.n)) : message.markdown;
  const hasText = message.markdown.trim() !== '';

  return (
    <article
      data-slot="chat-message"
      data-role="assistant"
      data-status={status}
      aria-label={m.chat.brainAnswer}
      aria-busy={streaming}
      className={cn('flex flex-col gap-3', className)}
    >
      <header className="flex items-center gap-2">
        <ActorAvatar actor={ASSISTANT} size="sm" withTooltip={false} />
        <span className="text-sm font-bold">Brain</span>
        <span className="min-w-0 truncate text-xs text-muted-foreground">
          {streaming ? m.chat.responding : [message.model, formatTime(message.createdAt)].filter(Boolean).join(' · ')}
        </span>
      </header>

      {message.toolCalls && message.toolCalls.length > 0 ? <ToolCallTrace calls={message.toolCalls} /> : null}

      {hasText ? (
        <MarkdownText
          refs
          {...(onOpenTask ? { onOpenRef: onOpenTask } : {})}
          renderLink={renderLink}
          renderCodeBlock={renderCodeBlock}
          className="[&_h3]:text-base [&_h4]:text-base"
        >
          {markdown}
        </MarkdownText>
      ) : streaming ? (
        <p className="text-sm text-muted-foreground">{m.chat.thinking}</p>
      ) : null}

      {message.tasks && message.tasks.length > 0 ? (
        <ChatTaskList tasks={message.tasks} {...(onOpenTask ? { onOpenTask } : {})} />
      ) : null}

      {proposal ? (
        <ChatTaskProposal
          key={proposal.proposalId}
          proposal={proposal}
          deciding={decidingProposalId === proposal.proposalId}
          {...(proposalListOptions ? { listOptions: proposalListOptions } : {})}
          {...(proposalErrors?.[proposal.proposalId] === undefined ? {} : { error: proposalErrors[proposal.proposalId] })}
          {...(onAcceptProposal
            ? {
                onAccept: (input: ChatProposalAcceptInput) => {
                  onAcceptProposal(message.id, proposal.proposalId, input);
                },
              }
            : {})}
          {...(onDiscardProposal
            ? {
                onDiscard: () => {
                  onDiscardProposal(message.id, proposal.proposalId);
                },
              }
            : {})}
        />
      ) : null}

      {message.edits?.map((edit) => (
        <ChatTaskEdit
          key={edit.editId}
          edit={edit}
          undoing={undoingEditId === edit.editId}
          {...(editErrors?.[edit.editId] === undefined ? {} : { error: editErrors[edit.editId] })}
          {...(onUndoEdit
            ? {
                onUndo: () => {
                  onUndoEdit(message.id, edit.editId);
                },
              }
            : {})}
        />
      ))}

      {message.docActions?.map((action) => (
        <ChatDocAction
          key={action.actionId}
          action={action}
          undoing={undoingDocActionId === action.actionId}
          {...(docActionErrors?.[action.actionId] === undefined ? {} : { error: docActionErrors[action.actionId] })}
          {...(onUndoDocAction
            ? {
                onUndo: () => {
                  onUndoDocAction(message.id, action.actionId);
                },
              }
            : {})}
        />
      ))}

      {message.docEdits?.map((edit) => (
        <ChatDocEdit
          key={edit.editId}
          edit={edit}
          undoing={undoingDocEditId === edit.editId}
          {...(docEditErrors?.[edit.editId] === undefined ? {} : { error: docEditErrors[edit.editId] })}
          {...(onUndoDocEdit
            ? {
                onUndo: () => {
                  onUndoDocEdit(message.id, edit.editId);
                },
              }
            : {})}
        />
      ))}

      {message.structureActions?.map((action) => (
        <ChatStructureAction
          key={action.actionId}
          action={action}
          undoing={undoingStructureActionId === action.actionId}
          {...(structureActionErrors?.[action.actionId] === undefined ? {} : { error: structureActionErrors[action.actionId] })}
          {...(onUndoStructureAction
            ? {
                onUndo: () => {
                  onUndoStructureAction(message.id, action.actionId);
                },
              }
            : {})}
        />
      ))}

      {status === 'stopped' ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <SquareIcon aria-hidden className="size-3 fill-current" />
          {m.chat.youStopped}
        </p>
      ) : null}

      {failed ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0 text-warning" />
          {m.chat.incomplete}
        </p>
      ) : null}

      {!streaming && message.unsupportedClaims !== undefined && message.unsupportedClaims > 0 ? (
        <p className="flex items-start gap-1.5 text-xs text-pretty text-muted-foreground">
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warning" />
          <span>{m.chat.unsupportedClaims({ count: message.unsupportedClaims })}</span>
        </p>
      ) : null}

      {!streaming && citations && citations.length > 0 ? (
        <CitationSources citations={citations} {...(onOpenCitation ? { onOpen: onOpenCitation } : {})} />
      ) : null}

      {!streaming && !failed && onCopy && onRate ? (
        <AnswerActions
          feedback={message.feedback ?? null}
          onCopy={onCopy}
          onRate={onRate}
          defaultFeedbackOpen={defaultFeedbackOpen}
          {...(onSaveAsDoc ? { onSaveAsDoc } : {})}
          {...(onSaveAsTask ? { onSaveAsTask } : {})}
          className="-ml-1.5"
        />
      ) : null}

      {!streaming && !failed && showFollowUps && onFollowUp && message.followUps && message.followUps.length > 0 ? (
        <ul aria-label={m.chat.nextSteps} className="flex flex-wrap gap-1.5">
          {message.followUps.map((text) => (
            <li key={text} className="max-w-full">
              <button
                type="button"
                className={cn(
                  'min-h-7 max-w-full cursor-pointer rounded-md border border-border bg-card px-2.5 py-1 text-left text-xs text-pretty text-foreground transition-colors duration-fast hover:bg-accent',
                  focusRing,
                )}
                onClick={() => {
                  onFollowUp(text);
                }}
              >
                {text}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </article>
  );
}

export { ChatMessage, type ChatMessageProps };
