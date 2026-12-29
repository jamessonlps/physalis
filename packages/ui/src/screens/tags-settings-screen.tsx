import { cn } from 'cn';
import { PlusIcon, Trash2Icon } from 'lucide-react';
import { useState } from 'react';
import { m } from '@physalis/i18n';

import { Button } from '#components/button';
import { ConfirmDialog } from '#components/confirm-dialog';
import { Input } from '#components/input';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover';
import { Skeleton } from '#components/skeleton';
import { CATEGORY_SOLID_CLASS } from '#domain/category-badge';
import { CategoryColorPicker } from '#domain/category-color-picker';
import { EmptyState } from '#domain/empty-state';
import { TagChip } from '#domain/tag-chip';
import { CATEGORY_COLOR_LABEL, type CategoryColor, type NewTagInput, type ScreenState, type TagUsage } from '#lib/domain';
import { focusRing } from '#lib/styles';
import { Callout } from '#patterns/callout';
import { FormField } from '#patterns/form-field';
import { SettingsLayout } from '#patterns/settings-layout';

export interface TagsSettingsScreenProps {
  state: ScreenState;
  /** Workspace tags with the number of tasks that use each one. */
  tags: TagUsage[];
  onCreateTag: (input: NewTagInput) => void;
  onRenameTag: (tagId: string, name: string) => void;
  onChangeTagColor: (tagId: string, color: CategoryColor) => void;
  onDeleteTag: (tagId: string) => void;
  /** What prevented saving; it shows above the list and nothing was changed. */
  saveError?: string | null;
  onRetry?: () => void;
}

function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function NewTagForm({ tags, onCreate }: { tags: TagUsage[]; onCreate: (input: NewTagInput) => void }) {
  const [name, setName] = useState('');
  const [color, setColor] = useState<CategoryColor>('blue');
  const [touched, setTouched] = useState(false);
  const trimmed = name.trim();
  const error =
    trimmed === '' ? m.organize.tagNeedsName : tags.some((tag) => sameName(tag.name, trimmed)) ? m.organize.tagNameTaken : null;

  return (
    <form
      noValidate
      className="flex flex-wrap items-start gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        setTouched(true);
        if (error !== null) return;
        onCreate({ name: trimmed, color });
        setName('');
        setTouched(false);
      }}
    >
      <FormField label={m.organize.newTag} error={touched ? error : null} className="w-full sm:w-64">
        <Input
          placeholder={m.organize.tagNamePlaceholder}
          value={name}
          maxLength={40}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </FormField>
      <div className="flex flex-col gap-1">
        <span className="text-sm font-semibold text-foreground">{m.organize.color}</span>
        <Popover>
          <PopoverTrigger asChild>
            <Button type="button" variant="outline" aria-label={m.organize.newTagColorIs({ color: CATEGORY_COLOR_LABEL[color] })}>
              <span aria-hidden className={cn('size-3 rounded-full', CATEGORY_SOLID_CLASS[color])} />
              {CATEGORY_COLOR_LABEL[color]}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-auto">
            <CategoryColorPicker value={color} onChange={setColor} label={m.organize.newTagColor} />
          </PopoverContent>
        </Popover>
      </div>
      <Button type="submit" className="mt-6">
        <PlusIcon />
        {m.organize.createTag}
      </Button>
    </form>
  );
}

function TagRow({
  tag,
  others,
  onRename,
  onChangeColor,
  onDelete,
}: {
  tag: TagUsage;
  others: TagUsage[];
  onRename: (name: string) => void;
  onChangeColor: (color: CategoryColor) => void;
  onDelete: () => void;
}) {
  const [draft, setDraft] = useState(tag.name);
  const trimmed = draft.trim();
  const duplicate = others.some((other) => sameName(other.name, trimmed));
  const invalid = trimmed === '' || duplicate;

  function commit() {
    if (invalid) {
      setDraft(tag.name);
      return;
    }
    if (trimmed !== tag.name) onRename(trimmed);
  }

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border py-2 sm:flex-nowrap">
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={m.organize.tagColorIs({ name: tag.name, color: CATEGORY_COLOR_LABEL[tag.color] })}
            title={m.organize.swapColor}
            className={cn('size-5 shrink-0 cursor-pointer rounded-full', CATEGORY_SOLID_CLASS[tag.color], focusRing)}
          />
        </PopoverTrigger>
        <PopoverContent align="start" className="flex w-auto flex-col gap-3">
          <TagChip tag={tag} />
          <CategoryColorPicker value={tag.color} onChange={onChangeColor} label={m.organize.tagColor({ name: tag.name })} />
        </PopoverContent>
      </Popover>
      <Input
        aria-label={m.organize.tagName({ name: tag.name })}
        aria-invalid={draft !== tag.name && invalid ? true : undefined}
        className="h-8 min-w-0 flex-1 border-transparent bg-transparent font-semibold shadow-none hover:border-input sm:max-w-72"
        value={draft}
        maxLength={40}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') {
            setDraft(tag.name);
            event.currentTarget.blur();
          }
        }}
      />
      {duplicate && draft !== tag.name ? <span className="text-xs text-destructive">{m.organize.tagNameTaken}</span> : null}
      <span className="flex-1" />
      <span className="text-xs text-muted-foreground tabular-nums">
        {m.organize.tagUse({ count: tag.taskCount })}
      </span>
      <Button variant="ghost" size="icon-sm" aria-label={m.organize.deleteTagNamed({ name: tag.name })} className="text-muted-foreground" onClick={onDelete}>
        <Trash2Icon />
      </Button>
    </li>
  );
}

export function TagsSettingsScreen({
  state,
  tags,
  onCreateTag,
  onRenameTag,
  onChangeTagColor,
  onDeleteTag,
  saveError = null,
  onRetry,
}: TagsSettingsScreenProps) {
  const [deleting, setDeleting] = useState<TagUsage | null>(null);

  return (
    <SettingsLayout
      section="tags"
      description={m.organize.tagsDescription}
      busy={state === 'loading'}
    >
      {saveError ? (
        <Callout tone="error" title={m.organize.tagNotSaved}>
          {saveError}
        </Callout>
      ) : null}

      {state === 'loading' ? (
        <ul className="border-t border-border" aria-busy>
          {Array.from({ length: 5 }, (_, index) => (
            <li key={index} className="flex items-center gap-3 border-b border-border py-3">
              <Skeleton className="size-5 rounded-full" />
              <Skeleton className="h-4 w-40" />
              <span className="flex-1" />
              <Skeleton className="h-4 w-16" />
            </li>
          ))}
          <span className="sr-only">{m.organize.loadingTags}</span>
        </ul>
      ) : null}

      {state === 'error' ? (
        <EmptyState
          kind="error"
          title={m.organize.tagsFailed}
          description={m.lists.loadFailedDescription}
          action={
            onRetry ? (
              <Button variant="outline" onClick={onRetry}>
                {m.common.tryAgain}
              </Button>
            ) : null
          }
        />
      ) : null}

      {state === 'ready' ? (
        <>
          <NewTagForm tags={tags} onCreate={onCreateTag} />
          {tags.length === 0 ? (
            <EmptyState
              kind="empty"
              title={m.organize.noTagsYet}
              description={m.organize.noTagsYetDescription}
            />
          ) : (
            <section aria-label={m.organize.workspaceTags}>
              <ul className="border-t border-border">
                {tags.map((tag) => (
                  <TagRow
                    key={`${tag.id}:${tag.name}`}
                    tag={tag}
                    others={tags.filter((other) => other.id !== tag.id)}
                    onRename={(name) => {
                      onRenameTag(tag.id, name);
                    }}
                    onChangeColor={(color) => {
                      onChangeTagColor(tag.id, color);
                    }}
                    onDelete={() => {
                      setDeleting(tag);
                    }}
                  />
                ))}
              </ul>
            </section>
          )}
        </>
      ) : null}

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(next) => {
          if (!next) setDeleting(null);
        }}
        title={deleting ? m.organize.deleteTagTitle({ name: deleting.name }) : m.organize.deleteTagTitleUnnamed}
        description={
          deleting
            ? deleting.taskCount === 0
              ? m.organize.deleteUnusedTag
              : m.organize.deleteUsedTag({ count: deleting.taskCount })
            : ''
        }
        confirmLabel={m.organize.deleteTag}
        cancelLabel={m.organize.keepTag}
        onConfirm={() => {
          if (deleting) onDeleteTag(deleting.id);
          setDeleting(null);
        }}
      />
    </SettingsLayout>
  );
}
