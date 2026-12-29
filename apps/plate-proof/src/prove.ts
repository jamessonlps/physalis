import { chromium, expect } from '@playwright/test';
import { NodeApi } from 'platejs';
import { startRuntime } from './runtime.ts';
import { assertRef } from './schema.ts';

async function prove() {
  const ref = process.env['PROOF_REF'] ?? 'TASK-123';
  const agentText = process.env['PROOF_AGENT_TEXT'] ?? 'Note from the agent';
  const typedText = process.env['PROOF_TYPED_TEXT'] ?? 'Typed in the browser';
  assertRef(ref);
  if (!agentText.trim() || !typedText.trim()) throw new Error('The proof texts cannot be empty.');
  const runtime = await startRuntime();
  try {
    const browser = await chromium.launch({ headless: true, timeout: 30_000 });
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(30_000);
      const errors: string[] = [];
      page.on('pageerror', (error) => { errors.push(error.message); });
      await page.goto(runtime.url);
      await expect(page.getByRole('status'), 'Client did not sync').toHaveText('Synced', { timeout: 30_000 });
      const editor = page.getByRole('textbox', { name: 'Proof document' });
      await runtime.append(agentText, ref);
      await expect(editor, "Agent's text did not appear in the editor").toContainText(agentText, { timeout: 30_000 });
      console.log('CLIENT_SAW_AGENT_TEXT=1');
      await expect(editor.locator(`[data-mention-ref="${ref}"][contenteditable="false"]`), 'Mention did not appear as a void element').toHaveText(ref, { timeout: 30_000 });
      console.log('CLIENT_SAW_MENTION=1');
      await editor.click();
      await page.keyboard.press('Control+End');
      await page.keyboard.press('Enter');
      await page.keyboard.insertText(typedText);
      await expect.poll(() => runtime.read().map((node) => NodeApi.string(node)).join('\n'), {
        message: 'Text typed did not reach the Y.Doc of the server', timeout: 30_000,
      }).toContain(typedText);
      console.log('SERVER_SAW_TYPED_TEXT=1');
      expect(errors, 'Errors of the client').toEqual([]);
      const markdown = runtime.markdown();
      expect(markdown).toContain(agentText);
      expect(markdown).toContain(typedText);
      expect(markdown).toContain(ref);
      console.log(`--- markdown ---\n${markdown.trimEnd()}\n--- end ---`);
    } finally { await browser.close(); }
  } finally { await runtime.close(); }
}

try { await prove(); }
catch (error) { console.error(error); process.exitCode = 1; }
