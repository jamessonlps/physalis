import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { CheckIcon, CopyIcon, FilePlus2Icon, ListPlusIcon, ThumbsDownIcon, ThumbsUpIcon, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useState, type ComponentProps } from 'react';

import { Button } from '#components/button';
import { Label } from '#components/label';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover';
import { RadioGroup, RadioGroupItem } from '#components/radio-group';
import { Textarea } from '#components/textarea';
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/tooltip';
import {
  CHAT_FEEDBACK_REASONS,
  CHAT_FEEDBACK_REASON_LABEL,
  isFeedbackReason,
  type ChatFeedback,
  type ChatFeedbackReason,
} from '#lib/chat';

function ActionButton({
  icon: Icon,
  label,
  pressed,
  className,
  ...props
}: Omit<ComponentProps<typeof Button>, 'children'> & { icon: LucideIcon; label: string; pressed?: boolean }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          {...(pressed === undefined ? {} : { 'aria-pressed': pressed })}
          className={cn('text-muted-foreground hover:text-foreground', pressed === true && 'bg-accent text-foreground', className)}
          {...props}
        >
          <Icon />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function NegativeFeedbackForm({
  initial,
  onSubmit,
  onCancel,
}: {
  initial: ChatFeedback | null;
  onSubmit: (feedback: ChatFeedback) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [reason, setReason] = useState<ChatFeedbackReason | null>(initial?.reason ?? null);
  const [note, setNote] = useState(initial?.note ?? '');

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (reason === null) return;
        const trimmed = note.trim();
        onSubmit({ rating: 'down', reason, ...(trimmed === '' ? {} : { note: trimmed }) });
      }}
    >
      <div className="flex flex-col gap-0.5">
        <p className="text-sm font-bold">{m.chat.whatWentWrong}</p>
        <p className="text-xs text-pretty text-muted-foreground">
          {m.chat.feedbackIntro}
        </p>
      </div>
      <RadioGroup
        aria-label={m.chat.feedbackReasonLabel}
        value={reason ?? ''}
        onValueChange={(value) => {
          if (isFeedbackReason(value)) setReason(value);
        }}
        className="gap-1"
      >
        {CHAT_FEEDBACK_REASONS.map((item) => (
          <div key={item} className="flex min-h-7 items-center gap-2">
            <RadioGroupItem value={item} id={`${id}-${item}`} />
            <Label htmlFor={`${id}-${item}`} className="flex-1 cursor-pointer text-sm font-normal text-foreground">
              {CHAT_FEEDBACK_REASON_LABEL[item]}
            </Label>
          </div>
        ))}
      </RadioGroup>
      <Textarea
        aria-label={m.chat.feedbackMore}
        placeholder={m.chat.feedbackMore}
        className="min-h-14"
        value={note}
        onChange={(event) => {
          setNote(event.target.value);
        }}
      />
      <div className="flex justify-end gap-1.5">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {m.common.cancel}
        </Button>
        <Button type="submit" size="sm" disabled={reason === null}>
          {m.chat.submitFeedback}
        </Button>
      </div>
    </form>
  );
}

interface AnswerActionsProps {
  /** Current rating of the answer; null or absent means no rating. */
  feedback?: ChatFeedback | null;
  onCopy: () => void;
  /** Without this function, the "Save as doc" button does not appear. */
  onSaveAsDoc?: () => void;
  /** Without this function, the "Save as task" button does not appear. */
  onSaveAsTask?: () => void;
  /** Positive or negative rating (with the reason), or null to remove the rating. */
  onRate: (feedback: ChatFeedback | null) => void;
  /** Reason form open on mount (for stories). */
  defaultFeedbackOpen?: boolean;
  className?: string;
}

function AnswerActions({
  feedback = null,
  onCopy,
  onSaveAsDoc,
  onSaveAsTask,
  onRate,
  defaultFeedbackOpen = false,
  className,
}: AnswerActionsProps) {
  const [copied, setCopied] = useState(false);
  const [reasonOpen, setReasonOpen] = useState(defaultFeedbackOpen);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => {
      setCopied(false);
    }, 1400);
    return () => {
      window.clearTimeout(timer);
    };
  }, [copied]);

  const up = feedback?.rating === 'up';
  const down = feedback?.rating === 'down';

  return (
    <div data-slot="answer-actions" role="group" aria-label={m.chat.answerActions} className={cn('flex items-center gap-0.5', className)}>
      <ActionButton
        icon={copied ? CheckIcon : CopyIcon}
        label={copied ? m.chat.answerCopied : m.chat.copyResponse}
        onClick={() => {
          onCopy();
          setCopied(true);
        }}
      />
      {onSaveAsDoc ? <ActionButton icon={FilePlus2Icon} label={m.chat.saveAsDoc} onClick={onSaveAsDoc} /> : null}
      {onSaveAsTask ? <ActionButton icon={ListPlusIcon} label={m.chat.saveAsTask} onClick={onSaveAsTask} /> : null}
      <span aria-hidden className="mx-1 h-4 w-px bg-border" />
      <ActionButton
        icon={ThumbsUpIcon}
        label={up ? m.chat.removeGoodRating : m.chat.goodResponse}
        pressed={up}
        onClick={() => {
          onRate(up ? null : { rating: 'up' });
        }}
      />
      <Popover
        open={reasonOpen}
        onOpenChange={(next) => {
          if (next && down) {
            onRate(null);
            return;
          }
          setReasonOpen(next);
        }}
      >
        <PopoverTrigger asChild>
          <ActionButton icon={ThumbsDownIcon} label={down ? m.chat.removeBadRating : m.chat.badResponse} pressed={down} />
        </PopoverTrigger>
        <PopoverContent align="start" className="w-80">
          <NegativeFeedbackForm
            initial={feedback?.rating === 'down' ? feedback : null}
            onSubmit={(next) => {
              setReasonOpen(false);
              onRate(next);
            }}
            onCancel={() => {
              setReasonOpen(false);
            }}
          />
        </PopoverContent>
      </Popover>
      {down ? <span className="ml-1.5 text-xs text-muted-foreground">{m.chat.sentForReview}</span> : null}
    </div>
  );
}

export { AnswerActions, type AnswerActionsProps };
