import { forceLocale } from '@physalis/i18n/testing';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

forceLocale('en');
const { PRIORITY_LABEL, SETTINGS_SECTION_LABEL, STATUS_GROUP_LABEL } = await import('./domain.ts');
const { DRAG_ANNOUNCEMENT, MOVE_REFUSAL, policyConfirmation } = await import('./hierarchy-move.ts');
const { attachmentProblem, canLink } = await import('./workspace.ts');
const { actorDescription } = await import('../domain/actor-avatar.tsx');
const { BlockedMark } = await import('../domain/blocked-mark.tsx');

describe('[i18n:shell-en] the frame and the shared pieces in English', () => {
  it('[i18n:shell-en] the labels other areas read from the model', () => {
    expect(STATUS_GROUP_LABEL['not-started']).toBe('Not started');
    expect(PRIORITY_LABEL.none).toBe('No priority');
    expect(SETTINGS_SECTION_LABEL.fields).toBe('Custom fields');
  });

  it('[i18n:shell-en] the announcements of a drag, one sentence per zone', () => {
    const move = { kind: 'move', target: { parent: null, beforeId: null, afterId: null } } as const;

    expect(DRAG_ANNOUNCEMENT.over('A', 'B', 'before', move)).toBe('Dropping puts A before B.');
    expect(DRAG_ANNOUNCEMENT.over('A', 'B', 'inside', move)).toBe('Dropping puts A inside B.');
    expect(DRAG_ANNOUNCEMENT.end('A', 'B', 'after', move)).toBe('A was dropped after B.');
    expect(DRAG_ANNOUNCEMENT.end('A', 'B', 'after', { kind: 'refused', reason: MOVE_REFUSAL.here })).toBe('A was not moved: Already here.');
    expect(MOVE_REFUSAL.tooDeep).toBe('Goes past the limit of 4 levels');
    expect(policyConfirmation({ fromLocalOnly: false, toLocalOnly: true }).title).toBe('Move to a Local only space?');
  });

  it('[i18n:shell-en] the refusals of a file and of a link', () => {
    expect(attachmentProblem({ name: 'a.txt', size: 0 })).toBe('a.txt is empty.');
    expect(canLink('TASK-1', 'TASK-1', 'related', [])).toBe("A task can't be linked to itself.");
  });

  it('[i18n:shell-en] an actor and the blocked mark', () => {
    expect(actorDescription({ id: '1', name: 'Codex', kind: 'agent' })).toBe('Codex (agent)');
    expect(actorDescription({ id: '2', name: 'Ana', kind: 'human', isCurrentUser: true })).toBe('Ana (you)');

    const chip = renderToStaticMarkup(createElement(BlockedMark, { count: 2 }));
    expect(chip).toContain('title="Blocked by 2 open tasks"');
    expect(chip).toContain('<span class="sr-only"> by 2 open tasks</span>');
    expect(renderToStaticMarkup(createElement(BlockedMark, { count: 1, variant: 'icon' }))).toContain('<span class="sr-only">Blocked by 1 open task</span>');
  });
});
