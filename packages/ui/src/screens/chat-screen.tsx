import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { ArrowDownIcon, ArrowLeftIcon, CornerDownRightIcon, HistoryIcon, SparklesIcon, SquarePenIcon, XIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject, type UIEvent } from 'react';

import { Button } from '#components/button';
import { Kbd } from '#components/kbd';
import { Skeleton } from '#components/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/tooltip';
import { ChatComposer } from '#domain/chat-composer';
import { ChatMessage } from '#domain/chat-message';
import { ChatUsagePopover } from '#domain/chat-usage';
import { ConversationList } from '#domain/conversation-list';
import { EmptyState } from '#domain/empty-state';
import {
  answerTextForCopy,
  chatFailureBlocks,
  chatFailureText,
  earlierMessagesText,
  earlierScrollTop,
  type ChatCitation,
  type EarlierAnchor,
  type ChatContextItem,
  type ChatConversation,
  type ChatConversationSummary,
  type ChatFailure,
  type ChatFeedback,
  type ChatMessageData,
  type ChatProposalAcceptInput,
  type ChatProposalListOption,
  type ChatPageLoadState,
  type ChatProvider,
  type ChatSelection,
  type ChatSuggestion,
  type ChatUsage,
  chatScrollSignature,
} from '#lib/chat';
import type { ScreenState } from '#lib/domain';
import { focusRing } from '#lib/styles';
import { Callout, type CalloutTone } from '#patterns/callout';

export type ChatView = 'chat' | 'history';

export interface ChatScreenProps {
  /** State of the open conversation: loading, ready, or failed to load. */
  state: ScreenState;
  /** The open conversation; a null id is a conversation not started yet. */
  conversation: ChatConversation;
  /** History, from the most recent to the oldest. */
  conversations: ChatConversationSummary[];
  /** State of the history: loading, ready, or failed to load. */
  historyState?: ScreenState;
  /** Reads the history again after an error. */
  onReloadHistory?: () => void;
  /** There are older conversations on the server: the end of the history shows "Show more conversations". */
  hasMoreConversations?: boolean;
  /** The next page of the history: idle, loading or failed. */
  moreConversationsState?: ChatPageLoadState;
  onLoadMoreConversations?: () => void;
  /** The conversation has messages before the ones shown: the top shows "Earlier messages". */
  hasEarlier?: boolean;
  /** The earlier messages: idle, loading or failed. */
  earlierState?: ChatPageLoadState;
  /** Loads the earlier messages (and retries after an error); the scroll position stays where it was. */
  onLoadEarlier?: () => void;
  /** Now (ISO 8601). */
  now: string;
  providers: ChatProvider[];
  selection: ChatSelection;
  onSelectionChange: (selection: ChatSelection) => void;
  /** What is in the context of the next question. */
  context: ChatContextItem[];
  contextOptions: ChatContextItem[];
  onAddContext: (item: ChatContextItem) => void;
  onRemoveContext: (item: ChatContextItem) => void;
  onAttachFiles?: (files: File[]) => void;
  /** With this function, the + menu searches on the server: each text typed in its field reaches here (see `ContextPicker`). */
  onContextQueryChange?: (query: string) => void;
  contextLoading?: boolean;
  contextError?: boolean;
  onContextRetry?: () => void;
  /** Suggestions for the start screen. */
  suggestions?: ChatSuggestion[];
  /** Why the last question went unanswered: daily limit, retry, AI setup, or a context that needs another model. */
  failure?: ChatFailure | null;
  onSend: (text: string) => void;
  onStop: () => void;
  /** Retry after a failure, or resend the question with another model. */
  onRetry?: () => void;
  /** Reads the conversation again after a load error. */
  onReload?: () => void;
  /** Opens "Settings > AI", the action of the "setup" failure. */
  onOpenAiSettings?: () => void;
  onNewConversation: () => void;
  onOpenConversation: (id: string) => void;
  onRenameConversation: (id: string, title: string) => void;
  onDeleteConversation: (id: string) => void;
  /** Opens the task panel; refs in the text and task lines become clickable. */
  onOpenTask?: (ref: string) => void;
  /** Opens the item of a citation. */
  onOpenCitation?: (citation: ChatCitation) => void;
  onCopyCode?: (code: string) => void;
  /** Receives the ready text (with the list of sources) of an answer. */
  onCopyAnswer: (message: ChatMessageData, text: string) => void;
  onSaveAsDoc?: (message: ChatMessageData) => void;
  onSaveAsTask?: (message: ChatMessageData) => void;
  onRateAnswer: (message: ChatMessageData, feedback: ChatFeedback | null) => void;
  /** The lists where the person can create the tasks of a Brain proposal. */
  proposalListOptions?: ChatProposalListOption[];
  /** The id of the proposal being accepted or discarded right now. */
  decidingProposalId?: string | null;
  /** The error message of the last attempt to decide, by proposal id. */
  proposalErrors?: Readonly<Record<string, string>>;
  /** Creates the checked tasks in the chosen list. Without both functions, the proposal is shown read-only. */
  onAcceptProposal?: (messageId: string, proposalId: string, input: ChatProposalAcceptInput) => void;
  /** Discards the proposal: it deletes nothing and asks for no confirmation. */
  onDiscardProposal?: (messageId: string, proposalId: string) => void;
  /** Reverts the task that the Brain edited to what it was. Without this function, the edit cards are shown read-only. */
  onUndoEdit?: (messageId: string, editId: string) => void;
  /** The id of the edit being undone right now. */
  undoingEditId?: string | null;
  /** The error message of the last undo attempt, by edit id. */
  editErrors?: Readonly<Record<string, string>>;
  /** Brings back the doc the Brain archived, sent to the "Trash" or restored. Without this function, the doc action cards are read-only. */
  onUndoDocAction?: (messageId: string, actionId: string) => void;
  /** The id of the doc action being undone right now. */
  undoingDocActionId?: string | null;
  /** The error message of the last undo attempt, by doc action id. */
  docActionErrors?: Readonly<Record<string, string>>;
  /**
   * Takes back what the Brain wrote in a doc, by the version history (only the passages nobody changed after). Without this
   * function, the doc edit cards are read-only.
   */
  onUndoDocEdit?: (messageId: string, editId: string) => void;
  /** The id of the doc edit being undone right now. */
  undoingDocEditId?: string | null;
  /** The error message of the last undo attempt, by doc edit id. */
  docEditErrors?: Readonly<Record<string, string>>;
  /**
   * Puts back what the Brain did to the structure (a folder or a list it created is archived; a move goes back). Without this
   * function, the structure action cards are read-only.
   */
  onUndoStructureAction?: (messageId: string, actionId: string) => void;
  /** The id of the structure action being undone right now. */
  undoingStructureActionId?: string | null;
  /** The error message of the last undo attempt, by structure action id. */
  structureActionErrors?: Readonly<Record<string, string>>;
  /** With this function, the menu of each conversation in the history gains "Export as Markdown". */
  onExportConversation?: (id: string) => void;
  /** The usage of the open conversation; `null` until it arrives. Without `usage` and `onOpenUsage`, the usage button does not appear. */
  usage?: ChatUsage | null;
  usageLoading?: boolean;
  usageError?: boolean;
  /** The usage popover was opened (or "Try again" was pressed): the web loads the usage only here. */
  onOpenUsage?: () => void;
  /** With this function, the close-panel button appears. */
  onClose?: () => void;
  /** Panel already on the start screen, in the history (for stories). */
  defaultView?: ChatView;
  /** Focuses the field on mount, as when the panel opens. */
  autoFocus?: boolean;
  /** Form for the reason of a negative rating, open on mount (for stories). */
  defaultFeedbackOpen?: boolean;
  /** History conversation with the actions menu open on mount (for stories). */
  defaultMenuFor?: string;
  /** Usage popover open on mount (for stories). */
  defaultUsageOpen?: boolean;
}

function HeaderButton({
  label,
  hint,
  pressed,
  children,
  onClick,
}: {
  label: string;
  hint?: string;
  pressed?: boolean;
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={label}
          {...(pressed === undefined ? {} : { 'aria-pressed': pressed })}
          className={cn(pressed === true && 'bg-accent')}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {label}
        {hint ? <Kbd>{hint}</Kbd> : null}
      </TooltipContent>
    </Tooltip>
  );
}

function ChatStart({ suggestions, onPick }: { suggestions: ChatSuggestion[]; onPick: (prompt: string) => void }) {
  return (
    <div data-slot="chat-start" className="flex flex-1 flex-col justify-center gap-6 px-5 py-8">
      <div className="flex flex-col gap-3">
        <span aria-hidden className="flex size-10 items-center justify-center rounded-lg bg-actor-agent text-background shadow-sm">
          <SparklesIcon className="size-5" />
        </span>
        <div className="flex flex-col gap-1">
          <h2 className="text-xl font-bold tracking-tight">{m.chat.startTitle}</h2>
          <p className="max-w-sm text-sm text-pretty text-muted-foreground">
            {m.chat.startDescription}
          </p>
        </div>
      </div>
      {suggestions.length > 0 ? (
        <ul aria-label={m.chat.suggestionsLabel} className="border-t border-border">
          {suggestions.map((item) => (
            <li key={item.id} className="border-b border-border">
              <button
                type="button"
                className={cn(
                  'group/suggestion flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-xs px-1 py-2 text-left text-sm transition-colors duration-fast hover:bg-accent',
                  focusRing,
                )}
                onClick={() => {
                  onPick(item.prompt);
                }}
              >
                <CornerDownRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground group-hover/suggestion:text-primary" />
                <span className="min-w-0 flex-1 text-pretty">{item.title}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function MessagesSkeleton() {
  return (
    <div aria-busy className="flex flex-1 flex-col gap-6 px-4 py-4">
      <div className="flex justify-end">
        <Skeleton className="h-9 w-3/5 rounded-lg" />
      </div>
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <Skeleton className="size-6 rounded-md" />
          <Skeleton className="h-4 w-24" />
        </div>
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-11/12" />
        <Skeleton className="h-4 w-2/3" />
      </div>
      <span className="sr-only">{m.chat.loadingConversation}</span>
    </div>
  );
}

function useEscapeToClose(rootRef: RefObject<HTMLElement | null>, onClose: (() => void) | undefined) {
  useEffect(() => {
    if (!onClose) return undefined;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target;
      if (!(target instanceof HTMLElement) || !rootRef.current?.contains(target)) return;
      if (target.closest('input, textarea, select, [role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"]')) return;
      if (document.querySelector('[data-radix-popper-content-wrapper], [role="dialog"][data-state="open"], [data-slot="task-panel"]')) return;
      onClose?.();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [rootRef, onClose]);
}

function EarlierMessages({ state, onLoad }: { state: ChatPageLoadState; onLoad: () => void }) {
  if (state === 'error') {
    return (
      <div role="alert" className="flex items-center justify-center gap-2 text-xs text-muted-foreground">
        <span>{earlierMessagesText('error')}</span>
        <Button variant="outline" size="sm" onClick={onLoad}>
          {m.common.tryAgain}
        </Button>
      </div>
    );
  }
  return (
    <Button variant="ghost" size="sm" className="self-center" loading={state === 'loading'} onClick={onLoad}>
      {earlierMessagesText(state)}
    </Button>
  );
}

const FAILURE_TONE: Record<ChatFailure['kind'], CalloutTone> = { limit: 'warning', retry: 'error', setup: 'error', policy: 'warning' };

function FailureNotice({
  failure,
  now,
  blocked,
  onRetry,
  onOpenAiSettings,
}: {
  failure: ChatFailure;
  now: string;
  blocked: boolean;
  onRetry: (() => void) | undefined;
  onOpenAiSettings: (() => void) | undefined;
}) {
  const { title, body } = chatFailureText(failure, now);
  let action: ReactNode = null;
  if (failure.kind === 'retry' && onRetry) {
    action = (
      <Button size="sm" variant="outline" onClick={onRetry}>
        {m.common.tryAgain}
      </Button>
    );
  } else if (failure.kind === 'setup' && onOpenAiSettings) {
    action = (
      <Button size="sm" variant="outline" onClick={onOpenAiSettings}>
        {m.chat.openAiSettings}
      </Button>
    );
  } else if (failure.kind !== 'retry' && failure.kind !== 'setup' && !blocked && onRetry) {
    action = (
      <Button size="sm" variant="outline" onClick={onRetry}>
        {m.chat.resend}
      </Button>
    );
  }
  return (
    <Callout tone={FAILURE_TONE[failure.kind]} title={title} actions={action}>
      {body}
    </Callout>
  );
}

export function ChatScreen({
  state,
  conversation,
  conversations,
  historyState = 'ready',
  onReloadHistory,
  hasMoreConversations = false,
  moreConversationsState = 'idle',
  onLoadMoreConversations,
  hasEarlier = false,
  earlierState = 'idle',
  onLoadEarlier,
  now,
  providers,
  selection,
  onSelectionChange,
  context,
  contextOptions,
  onAddContext,
  onRemoveContext,
  onAttachFiles,
  onContextQueryChange,
  contextLoading = false,
  contextError = false,
  onContextRetry,
  suggestions = [],
  failure = null,
  onSend,
  onStop,
  onRetry,
  onReload,
  onOpenAiSettings,
  onNewConversation,
  onOpenConversation,
  onRenameConversation,
  onDeleteConversation,
  onOpenTask,
  onOpenCitation,
  onCopyCode,
  onCopyAnswer,
  onSaveAsDoc,
  onSaveAsTask,
  onRateAnswer,
  proposalListOptions,
  decidingProposalId,
  proposalErrors,
  onAcceptProposal,
  onDiscardProposal,
  onUndoEdit,
  undoingEditId,
  editErrors,
  onUndoDocAction,
  undoingDocActionId,
  docActionErrors,
  onUndoDocEdit,
  undoingDocEditId,
  docEditErrors,
  onUndoStructureAction,
  undoingStructureActionId,
  structureActionErrors,
  onExportConversation,
  usage,
  usageLoading = false,
  usageError = false,
  onOpenUsage,
  onClose,
  defaultView = 'chat',
  autoFocus = false,
  defaultFeedbackOpen = false,
  defaultMenuFor,
  defaultUsageOpen = false,
}: ChatScreenProps) {
  const [view, setView] = useState<ChatView>(defaultView);
  const rootRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const [showJump, setShowJump] = useState(false);
  useEscapeToClose(rootRef, onClose);

  const messages = conversation.messages;
  const last = messages[messages.length - 1];
  const generating = last?.role === 'assistant' && last.status === 'streaming';
  const hasProvider = providers.length > 0;
  const lastAnswerId = [...messages].reverse().find((item) => item.role === 'assistant')?.id;
  const signature = chatScrollSignature(last);
  const firstId = messages[0]?.id;
  const anchorRef = useRef<EarlierAnchor | null>(null);
  const conversationId = conversation.id;

  useLayoutEffect(() => {
    const element = scrollRef.current;
    const anchor = anchorRef.current;
    if (!element || anchor === null) return;
    anchorRef.current = null;
    const top = earlierScrollTop(anchor, conversationId, element.scrollHeight);
    if (top !== null) element.scrollTop = top;
  }, [firstId, conversationId]);

  function loadEarlier() {
    const element = scrollRef.current;
    if (element) anchorRef.current = { conversationId, height: element.scrollHeight, top: element.scrollTop };
    onLoadEarlier?.();
  }

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    if (last?.role === 'user') stickRef.current = true;
    if (stickRef.current) element.scrollTop = element.scrollHeight;
  }, [signature, last?.role]);

  function onScroll(event: UIEvent<HTMLDivElement>) {
    const element = event.currentTarget;
    const near = element.scrollHeight - element.scrollTop - element.clientHeight < 96;
    stickRef.current = near;
    setShowJump(!near);
  }

  function send(text: string) {
    setView('chat');
    onSend(text);
  }

  const inHistory = view === 'history';
  const title = inHistory ? m.chat.history : conversation.title;

  let body;
  if (inHistory) {
    body = (
      <div className="flex min-h-0 flex-1 flex-col p-3">
        <ConversationList
          conversations={conversations}
          state={historyState}
          {...(onReloadHistory ? { onReload: onReloadHistory } : {})}
          {...(onLoadMoreConversations ? { hasMore: hasMoreConversations, moreState: moreConversationsState, onLoadMore: onLoadMoreConversations } : {})}
          activeId={conversation.id}
          now={now}
          className="flex-1"
          onNew={() => {
            setView('chat');
            onNewConversation();
          }}
          onOpen={(id) => {
            setView('chat');
            onOpenConversation(id);
          }}
          onRename={onRenameConversation}
          onDelete={onDeleteConversation}
          {...(onExportConversation ? { onExport: onExportConversation } : {})}
          {...(defaultMenuFor === undefined ? {} : { defaultMenuFor })}
        />
      </div>
    );
  } else if (state === 'loading') {
    body = <MessagesSkeleton />;
  } else if (state === 'error') {
    body = (
      <EmptyState
        kind="error"
        title={m.chat.conversationFailedTitle}
        description={m.chat.conversationFailedDescription}
        action={
          onReload ? (
            <Button variant="outline" onClick={onReload}>
              {m.common.tryAgain}
            </Button>
          ) : null
        }
      />
    );
  } else if (!hasProvider) {
    body = (
      <EmptyState
        title={m.chat.noProviderTitle}
        description={m.chat.noProviderDescription}
      />
    );
  } else if (messages.length === 0) {
    body = <ChatStart suggestions={suggestions} onPick={send} />;
  } else {
    body = (
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          key={conversation.id ?? 'new'}
          ref={scrollRef}
          role="log"
          aria-label={m.chat.messagesLabel}
          aria-relevant="additions text"
          onScroll={onScroll}
          className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 py-4"
        >
          {hasEarlier && onLoadEarlier ? <EarlierMessages state={earlierState} onLoad={loadEarlier} /> : null}
          {messages.map((message) => (
            <ChatMessage
              key={message.id}
              message={message}
              showFollowUps={message.id === lastAnswerId && !generating && failure === null}
              defaultFeedbackOpen={defaultFeedbackOpen && message.id === lastAnswerId}
              onFollowUp={send}
              {...(onOpenTask ? { onOpenTask } : {})}
              {...(onOpenCitation ? { onOpenCitation } : {})}
              {...(onCopyCode ? { onCopyCode } : {})}
              {...(proposalListOptions ? { proposalListOptions } : {})}
              {...(decidingProposalId === undefined ? {} : { decidingProposalId })}
              {...(proposalErrors ? { proposalErrors } : {})}
              {...(onAcceptProposal ? { onAcceptProposal } : {})}
              {...(onDiscardProposal ? { onDiscardProposal } : {})}
              {...(undoingEditId === undefined ? {} : { undoingEditId })}
              {...(editErrors ? { editErrors } : {})}
              {...(onUndoEdit ? { onUndoEdit } : {})}
              {...(undoingDocActionId === undefined ? {} : { undoingDocActionId })}
              {...(docActionErrors ? { docActionErrors } : {})}
              {...(onUndoDocAction ? { onUndoDocAction } : {})}
              {...(undoingDocEditId === undefined ? {} : { undoingDocEditId })}
              {...(docEditErrors ? { docEditErrors } : {})}
              {...(onUndoDocEdit ? { onUndoDocEdit } : {})}
              {...(undoingStructureActionId === undefined ? {} : { undoingStructureActionId })}
              {...(structureActionErrors ? { structureActionErrors } : {})}
              {...(onUndoStructureAction ? { onUndoStructureAction } : {})}
              {...(message.role === 'assistant'
                ? {
                    onCopy: () => {
                      onCopyAnswer(message, answerTextForCopy(message.markdown, message.citations));
                    },
                    onRate: (feedback: ChatFeedback | null) => {
                      onRateAnswer(message, feedback);
                    },
                    ...(onSaveAsDoc
                      ? {
                          onSaveAsDoc: () => {
                            onSaveAsDoc(message);
                          },
                        }
                      : {}),
                    ...(onSaveAsTask
                      ? {
                          onSaveAsTask: () => {
                            onSaveAsTask(message);
                          },
                        }
                      : {}),
                  }
                : {})}
            />
          ))}
        </div>
        {showJump ? (
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={m.chat.jumpToLatest}
            className="absolute right-4 bottom-3 rounded-full shadow-md"
            onClick={() => {
              const element = scrollRef.current;
              if (!element) return;
              stickRef.current = true;
              element.scrollTop = element.scrollHeight;
              setShowJump(false);
            }}
          >
            <ArrowDownIcon />
          </Button>
        ) : null}
      </div>
    );
  }

  const blockedReason = chatFailureBlocks(failure, selection) ? m.chat.limitBlocked : undefined;
  const failureNotice = failure === null ? null : <FailureNotice failure={failure} now={now} blocked={blockedReason !== undefined} {...{ onRetry, onOpenAiSettings }} />;

  return (
    <section ref={rootRef} data-slot="chat-screen" aria-label={m.chat.label} className="flex min-h-0 flex-1 flex-col bg-card">
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-border px-2">
        {inHistory ? (
          <HeaderButton
            label={m.chat.backToConversation}
            onClick={() => {
              setView('chat');
            }}
          >
            <ArrowLeftIcon />
          </HeaderButton>
        ) : null}
        <h2 className={cn('min-w-0 flex-1 truncate text-base font-bold', inHistory ? 'pl-0' : 'pl-2')}>{title}</h2>
        {inHistory || state !== 'ready' || conversation.id === null ? null : (
          <ChatUsagePopover
            usage={usage ?? null}
            loading={usageLoading}
            error={usageError}
            defaultOpen={defaultUsageOpen}
            {...(onOpenUsage ? { onOpen: onOpenUsage } : {})}
          />
        )}
        {inHistory ? null : (
          <HeaderButton
            label={m.chat.conversationHistory}
            pressed={false}
            onClick={() => {
              setView('history');
            }}
          >
            <HistoryIcon />
          </HeaderButton>
        )}
        <HeaderButton
          label={m.chat.newConversation}
          onClick={() => {
            setView('chat');
            onNewConversation();
          }}
        >
          <SquarePenIcon />
        </HeaderButton>
        {onClose ? (
          <HeaderButton label={m.chat.close} hint="I" onClick={onClose}>
            <XIcon />
          </HeaderButton>
        ) : null}
      </header>

      {body}

      {inHistory || state !== 'ready' || !hasProvider ? null : (
        <div className="flex shrink-0 flex-col gap-2 border-t border-border bg-background p-3">
          {failureNotice}
          <ChatComposer
            onSend={send}
            generating={generating}
            onStop={onStop}
            context={context}
            contextOptions={contextOptions}
            onAddContext={onAddContext}
            onRemoveContext={onRemoveContext}
            providers={providers}
            selection={selection}
            onSelectionChange={onSelectionChange}
            autoFocus={autoFocus}
            {...(onClose ? { onEscapeWhenEmpty: onClose } : {})}
            {...(onAttachFiles ? { onAttachFiles } : {})}
            {...(onContextQueryChange ? { onContextQueryChange, contextLoading, contextError } : {})}
            {...(onContextRetry ? { onContextRetry } : {})}
            {...(blockedReason ? { blockedReason } : {})}
          />
        </div>
      )}
    </section>
  );
}
