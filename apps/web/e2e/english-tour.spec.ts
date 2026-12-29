import { expect, test, type Page, type TestInfo } from '@playwright/test';

import { api, createArea, createDoc, createTask, textAt, token, workspaceOf } from './ai-and-search-kit.ts';
import { watchForPortuguese, type Finding } from './english-detector.ts';
import { setProfileLocale, signIn, signInWithPortugueseProfile } from './helpers.ts';

interface Words {
  readonly email: string;
  readonly actionsOf: (name: string) => string;
  readonly newList: string;
  readonly theme: string;
  readonly moreActions: RegExp;
}

const EN: Words = { email: 'Email', actionsOf: (name) => `Actions for ${name}`, newList: 'New list', theme: 'Theme', moreActions: /^More actions/ };
const PT: Words = { email: 'E-mail', actionsOf: (name) => `Ações de ${name}`, newList: 'Nova lista', theme: 'Tema', moreActions: /^Mais ações/ };

async function tour(page: Page, info: TestInfo, words: Words, enter: (page: Page) => Promise<void>): Promise<Map<string, Finding[]>> {
  const detector = watchForPortuguese(page);
  const stops = new Map<string, Finding[]>();

  const collect = async (stop: string): Promise<void> => {
    await expect.poll(() => detector.settled(), { message: `requests of ${stop}` }).toBe(0);
    await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0);
    stops.set(stop, await detector.scan(stop));
    await page.screenshot({ path: info.outputPath(`${stop}.png`), animations: 'disabled' });
  };
  const collectOpen = async (stop: string, role: 'menu' | 'dialog'): Promise<void> => {
    await expect(page.getByRole(role)).toBeVisible();
    await collect(stop);
    await expect(page.getByRole(role), `${stop} closed during the collection`).toBeVisible();
  };
  const visit = async (stop: string, path: string, heading: string): Promise<void> => {
    await page.goto(path);
    const titles = page.getByRole('heading', { level: 1 });
    await expect(titles.first()).toBeVisible();
    if (words === EN) await expect(page.getByRole('heading', { name: heading, level: 1, exact: true })).toBeVisible();
    await collect(stop);
  };

  await page.goto('/sign-in');
  await expect(page.getByLabel(words.email, { exact: true })).toBeVisible();
  await collect('sign-in');

  await enter(page);
  const ws = await workspaceOf(page);
  const area = await createArea(page, ws.id, 'tour');
  const spaceName = area.spaceName;
  const task = await createTask(page, ws.id, { listId: area.listId, title: `Tour task ${token()}`, priority: 'high', descriptionMd: 'Tour description' });
  const doc = await createDoc(page, ws.id, { listId: area.listId, title: `Tour doc ${token()}`, contentMd: 'Tour content of the doc.' });
  const gone = await createTask(page, ws.id, { listId: area.listId, title: `Tour trashed ${token()}` });
  await api(page, 'DELETE', `/workspaces/${ws.id}/tasks/${gone.id}?expectedRevision=${String(gone.revision)}`);
  const archivedTitle = `Tour archived ${token()}`;
  const archived = await createDoc(page, ws.id, { listId: area.listId, title: archivedTitle, contentMd: 'Old.' });
  await api(page, 'POST', `/workspaces/${ws.id}/docs/${archived.id}/archive`);
  const connection = await api(page, 'POST', `/workspaces/${ws.id}/connections`, { name: `Tour agent ${token()}`, scopes: ['tasks:write'], places: [{ kind: 'workspace' }], expiresInDays: 30 });

  await visit('my-work', '/', 'My work');
  await visit('inbox', '/notifications', 'Notifications');
  await visit('list', `/lists/${area.listId}`, area.listName);
  await visit('board', `/lists/${area.listId}/board`, area.listName);

  await page.goto(`/lists/${area.listId}?task=${task.ref}`);
  await expect(page.getByRole('heading', { name: task.title, level: 2 })).toBeVisible();
  await collect('task-panel');
  await page.getByRole('complementary').filter({ has: page.getByRole('heading', { name: task.title, level: 2 }) }).getByRole('button', { name: words.moreActions }).first().click();
  await collectOpen('task-menu', 'menu');
  await page.keyboard.press('Escape');

  await page.goto(`/tasks/${task.ref}`);
  await expect(page.getByRole('heading', { name: task.title })).toBeVisible();
  await collect('task-page');

  await visit('docs', '/docs', 'All docs');
  await page.goto(`/docs/${doc.ref}`);
  await expect(page.getByText('Tour content of the doc.')).toBeVisible();
  await collect('doc');
  await page.getByRole('main').getByRole('button', { name: words.moreActions }).first().click();
  await collectOpen('doc-menu', 'menu');
  await page.keyboard.press('Escape');

  await visit('search-empty', '/search', 'Search');
  await visit('search-results', `/search?q=${encodeURIComponent(task.title)}`, 'Search');
  await visit('approvals', '/approvals', 'Approvals');
  await visit('archived', '/archived', 'Archived');
  await page.getByRole('tab', { name: /^Docs/ }).click();
  await expect(page.getByText(archivedTitle)).toBeVisible();
  await collect('archived-docs');
  await visit('trash', '/trash', 'Trash');
  await visit('imports', '/imports/obsidian', 'Obsidian import');

  const sections = [
    ['appearance', 'Appearance'],
    ['account', 'Account'],
    ['tags', 'Tags'],
    ['fields', 'Custom fields'],
    ['ai', 'AI'],
    ['golden-set', 'Golden set'],
    ['connections', 'Connections'],
    ['github', 'GitHub'],
    ['backup', 'Backup'],
  ] as const;
  for (const [section, heading] of sections) await visit(`settings-${section}`, `/settings/${section}`, heading);
  await visit('settings-connection', `/settings/connections/${textAt(connection, 'connection', 'id')}`, textAt(connection, 'connection', 'name'));

  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.getByRole('button', { name: words.actionsOf(spaceName), exact: true }).click();
  await collectOpen('space-menu', 'menu');
  await page.getByRole('menuitem', { name: words.newList, exact: true }).click();
  await collectOpen('new-list-dialog', 'dialog');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();

  await page.getByRole('button', { name: words.theme, exact: true }).click();
  await collectOpen('theme-menu', 'menu');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();

  await page.keyboard.press('?');
  await collectOpen('shortcuts', 'dialog');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();

  await page.keyboard.press('ControlOrMeta+k');
  await collectOpen('command-palette', 'dialog');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();

  await page.goto('/?capture=1');
  await collectOpen('create-task-dialog', 'dialog');

  await page.goto('/?chat=new');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('complementary').getByRole('textbox')).toBeVisible();
  await collect('chat');

  return stops;
}

const report = (stops: Map<string, Finding[]>): string[] => [...stops.values()].flat().map(({ screen, text }) => `${screen}: ${text}`);

test.describe('profile in English', () => {
  test.use({ locale: 'en-US' });

  test('[e2e:english-tour] with the profile in English, no screen, menu or dialog shows interface text in Portuguese', async ({ page }, info) => {
    test.setTimeout(180_000);
    const stops = await tour(page, info, EN, signIn);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    expect(report(stops)).toEqual([]);
  });
});

test.describe('control: profile in pt-BR', () => {
  test.use({ locale: 'pt-BR' });

  test.beforeEach(async ({ request }) => {
    await setProfileLocale(request, 'pt-BR');
  });
  test.afterEach(async ({ request }) => {
    await setProfileLocale(request, 'en');
  });

  test('[e2e:english-tour] the same collection with the profile in pt-BR finds Portuguese on every stop', async ({ page }, info) => {
    test.setTimeout(180_000);
    const stops = await tour(page, info, PT, signInWithPortugueseProfile);
    expect([...stops].filter(([, findings]) => findings.length === 0).map(([stop]) => stop)).toEqual([]);
  });
});
