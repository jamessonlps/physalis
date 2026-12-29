import { m } from '@physalis/i18n';
import { CheckIcon, MessageSquareIcon, SquareIcon, TriangleAlertIcon, XIcon } from 'lucide-react';
import { useId, useState } from 'react';

import { Badge } from '#components/badge';
import { Button } from '#components/button';
import { Label } from '#components/label';
import { RichMessage } from '#components/rich-message';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/select';
import { Textarea } from '#components/textarea';
import { formatDateTime } from '#lib/format';
import {
  GOLDEN_CAUSE_LABEL,
  GOLDEN_CAUSES,
  GOLDEN_STATE_LABEL,
  goldenCauseOptionLabel,
  goldenDecidedText,
  goldenReasonText,
  unsupportedClaimsText,
  type GoldenCandidateItem,
  type GoldenCause,
  type GoldenDecision,
} from '#lib/golden';

import { CitationSources } from './citation';
import { MarkdownText } from './markdown';

export interface GoldenCandidateCardProps {
  item: GoldenCandidateItem;
  /** The decision being recorded now; the buttons stay busy. */
  deciding?: 'accept' | 'reject' | null;
  /** Why the last decision was not recorded, as a sentence. */
  error?: string | null;
  /** Accepts (with the chosen cause) or refuses, with the note; without this function, the card is read-only. */
  onDecide?: (decision: GoldenDecision) => void;
  /** The cause chosen on mount (for stories); without it, the candidate's cause, which the card follows until the person chooses another. */
  defaultCause?: GoldenCause;
  /** The note on mount (for stories). */
  defaultNote?: string;
}

function isGoldenCause(value: string): value is GoldenCause {
  return GOLDEN_CAUSES.some((cause) => cause === value);
}

const NOTE_MAX = 1000;

export function GoldenCandidateCard({ item, deciding = null, error = null, onDecide, defaultCause, defaultNote = '' }: GoldenCandidateCardProps) {
  const [picked, setPicked] = useState<GoldenCause | null>(defaultCause ?? null);
  const cause = picked ?? item.cause;
  const [note, setNote] = useState(defaultNote);
  const causeId = useId();
  const noteId = useId();
  const pending = item.state === 'pending';
  const busy = deciding !== null;
  const unsupported = unsupportedClaimsText(item.answer.unsupportedClaims);
  const decided = goldenDecidedText(item);

  return (
    <article
      data-slot="golden-candidate-card"
      data-state={item.state}
      aria-label={m.goldenSet.ratingOf({ title: item.conversationTitle })}
      className="flex flex-col gap-4 rounded-lg border border-border bg-card p-4"
    >
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <MessageSquareIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <h3 className="min-w-0 flex-1 truncate text-base font-bold text-foreground">{item.conversationTitle}</h3>
        <Badge variant={item.state === 'accepted' ? 'success' : item.state === 'rejected' ? 'secondary' : 'warning'}>{GOLDEN_STATE_LABEL[item.state]}</Badge>
        <span className="text-xs text-muted-foreground">
          <RichMessage text={m.goldenSet.ratedOn} marks={{ date: () => <time dateTime={item.createdAt}>{formatDateTime(item.createdAt)}</time> }} />
        </span>
      </header>

      <section aria-label={m.goldenSet.yourQuestion} className="flex flex-col gap-1">
        <h4 className="text-xs font-semibold text-muted-foreground">{m.goldenSet.yourQuestion}</h4>
        <p className="rounded-md bg-secondary px-3 py-2 text-sm leading-relaxed whitespace-pre-wrap text-secondary-foreground">
          {item.question ?? m.goldenSet.questionGone}
        </p>
      </section>

      <section aria-label={m.chat.brainAnswer} className="flex flex-col gap-2">
        <h4 className="text-xs font-semibold text-muted-foreground">{m.chat.brainAnswer}</h4>
        <div className="max-h-72 overflow-y-auto rounded-md border border-border px-3 py-2">
          <MarkdownText refs>{item.answer.markdown}</MarkdownText>
        </div>
        {item.answer.stopped ? (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <SquareIcon aria-hidden className="size-3 fill-current" />
            {m.chat.youStopped}
          </p>
        ) : null}
        {unsupported !== null ? (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0 text-warning" />
            {unsupported}
          </p>
        ) : null}
        {item.answer.citations.length > 0 ? <CitationSources citations={item.answer.citations} /> : <p className="text-xs text-muted-foreground">{m.goldenSet.noCitedSources}</p>}
      </section>

      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs font-semibold text-muted-foreground">{m.goldenSet.yourReason}</dt>
          <dd className="text-foreground">{goldenReasonText(item.rating.reason)}</dd>
        </div>
        {item.rating.note !== null ? (
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs font-semibold text-muted-foreground">{m.goldenSet.yourRatingNote}</dt>
            <dd className="break-words text-foreground">{item.rating.note}</dd>
          </div>
        ) : null}
        {!pending ? (
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs font-semibold text-muted-foreground">{m.goldenSet.cause}</dt>
            <dd className="text-foreground">
              {GOLDEN_CAUSE_LABEL[item.cause]}
              {item.cause === item.suggestedCause ? null : <span className="text-muted-foreground">{m.goldenSet.suggestedNote({ cause: GOLDEN_CAUSE_LABEL[item.suggestedCause] })}</span>}
            </dd>
          </div>
        ) : null}
        {!pending && item.note !== null ? (
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs font-semibold text-muted-foreground">{m.goldenSet.reviewNote}</dt>
            <dd className="break-words text-foreground">{item.note}</dd>
          </div>
        ) : null}
      </dl>

      {decided !== null ? <p className="text-xs text-muted-foreground">{decided}</p> : null}

      {pending && onDecide ? (
        <div className="flex flex-col gap-3 border-t border-border pt-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={causeId}>{m.goldenSet.cause}</Label>
              <Select
                value={cause}
                disabled={busy}
                onValueChange={(value) => {
                  if (isGoldenCause(value)) setPicked(value);
                }}
              >
                <SelectTrigger id={causeId} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {GOLDEN_CAUSES.map((option) => (
                    <SelectItem key={option} value={option}>
                      {goldenCauseOptionLabel(option, item.suggestedCause)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={noteId}>{m.goldenSet.noteOptional}</Label>
              <Textarea
                id={noteId}
                className="min-h-9"
                maxLength={NOTE_MAX}
                value={note}
                disabled={busy}
                placeholder={m.goldenSet.notePlaceholder}
                onChange={(event) => {
                  setNote(event.target.value);
                }}
              />
            </div>
          </div>
          {error !== null ? (
            <p role="alert" className="flex items-start gap-1.5 text-sm text-destructive">
              <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span>{error}</span>
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              loading={deciding === 'accept'}
              disabled={busy}
              onClick={() => {
                onDecide({ decision: 'accept', cause, note });
              }}
            >
              <CheckIcon />
              {m.goldenSet.accept}
            </Button>
            <Button
              size="sm"
              variant="outline"
              loading={deciding === 'reject'}
              disabled={busy}
              onClick={() => {
                onDecide({ decision: 'reject', note });
              }}
            >
              <XIcon />
              {m.goldenSet.reject}
            </Button>
          </div>
        </div>
      ) : null}
    </article>
  );
}
