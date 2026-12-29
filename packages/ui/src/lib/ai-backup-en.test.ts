import { forceLocale } from '@physalis/i18n/testing';
import { describe, expect, it } from 'vitest';

forceLocale('en');
const ai = await import('#lib/ai-settings');
const backup = await import('#lib/backup');
const { m } = await import('@physalis/i18n');

const budget = { day: '2026-12-18', limitMicros: 5_000_000, spentMicros: 420_000, reservedMicros: 0, calls: 12, inFlight: 0, maxInFlight: 2, resetsAt: '2026-12-19T00:00:00.000Z' };

describe('[i18n:ai-backup-en] the texts of AI settings and backup in English', () => {
  it('[i18n:ai-backup-en] the spending summary reads 0, 1 and 2 calls, and the cents keep the dollar sign', () => {
    expect(ai.aiBudgetSummary({ ...budget, calls: 0, spentMicros: 0 })).toBe('$0.00 of $5.00 today · 0 calls · resets at midnight');
    expect(ai.aiBudgetSummary({ ...budget, calls: 1 })).toBe('$0.42 of $5.00 today · 1 call · resets at midnight');
    expect(ai.aiBudgetSummary({ ...budget, calls: 2 })).toBe('$0.42 of $5.00 today · 2 calls · resets at midnight');
    expect(ai.formatUsdMicros(420)).toBe('$0.0004');
  });

  it('[i18n:ai-backup-en] the calls in progress read 0, 1 and 2, with the limit of the provider', () => {
    expect(m.aiSettings.inFlight({ count: 0, max: '4' })).toBe('0 calls in progress, up to 4 at a time');
    expect(m.aiSettings.inFlight({ count: 1, max: '4' })).toBe('1 call in progress, up to 4 at a time');
    expect(m.aiSettings.inFlight({ count: 2, max: '4' })).toBe('2 calls in progress, up to 4 at a time');
  });

  it('[i18n:ai-backup-en] the key and address states, the buttons and the removal confirmation', () => {
    expect(ai.aiCredentialStatus({ kind: 'key', state: 'missing', source: null, setAt: null })).toEqual({ text: 'No key', hint: null });
    expect(ai.aiCredentialStatus({ kind: 'url', state: 'missing', source: null, setAt: null })).toEqual({ text: 'No address', hint: null });
    expect(ai.aiCredentialStatus({ kind: 'key', state: 'configured', source: 'workspace', setAt: '2026-12-18T12:00:00.000Z' }).text).toBe('Key added on Dec 18, 2026');
    expect(ai.aiCredentialStatus({ kind: 'url', state: 'unreadable', source: 'workspace', setAt: null })).toEqual({
      text: "The saved address can't be read",
      hint: 'Add the address again or remove the saved one.',
    });
    expect(ai.aiCredentialSetLabel({ kind: 'key', state: 'configured', source: 'workspace', setAt: null })).toBe('Replace key');
    expect(ai.aiCredentialSetLabel({ kind: 'key', state: 'missing', source: null, setAt: null })).toBe('Add key');
    expect(ai.aiCredentialSetLabel({ kind: 'url', state: 'missing', source: null, setAt: null })).toBe('Add address');
    expect(ai.aiCredentialRemoveText({ kind: 'key', state: 'configured', source: 'workspace', setAt: null }, 'Anthropic')).toBe(
      'The saved key for Anthropic is deleted. If the server environment has a key for this provider, the app goes back to using it; if not, Anthropic is unavailable until you add another one.',
    );
  });

  it('[i18n:ai-backup-en] the provider and model phrases, with the reason of an unavailable option', () => {
    expect(ai.aiUnavailableText('missing_url')).toBe('The Ollama address is missing');
    expect(ai.aiUnavailableText('something_new')).toBe("This provider isn't available on the server");
    expect(ai.AI_PROVIDER_KIND_LABEL).toEqual({ cloud: 'Cloud', local: 'Local' });
    expect(ai.AI_DEFAULT_MODEL_LABEL).toBe('Server default');
    expect(ai.aiModelSourceText({ value: null, source: null, options: [] })).toBe("No model set: without one, this AI actions option doesn't work.");
    const option = { providerId: 'anthropic', modelId: 'haiku', label: 'Claude Haiku 5.5', providerName: 'Anthropic', available: true };
    expect(ai.aiModelSourceText({ value: { providerId: 'anthropic', modelId: 'haiku' }, source: 'default', options: [option] })).toBe('Default: Claude Haiku 5.5');
    const groups = ai.aiModelChoiceGroups(
      { options: [{ ...option, available: false }] },
      [{ id: 'anthropic', unavailable: 'Missing key for this provider' }],
    );
    expect(groups.at(-1)?.choices[0]?.label).toBe('Claude Haiku 5.5 · Missing key for this provider');
  });

  it('[i18n:ai-backup-en] the Brain groups read in English and each help ends with a period', () => {
    expect(ai.BRAIN_ABILITY_LABEL.structure).toBe('Create and move folders, lists, and docs');
    expect(ai.BRAIN_ABILITY_HELP.archive_docs).toBe('Archive, move to Trash, and restore docs. Only you can delete permanently.');
    for (const group of ai.BRAIN_ABILITY_GROUPS) expect(ai.BRAIN_ABILITY_HELP[group].endsWith('.')).toBe(true);
  });

  it('[i18n:ai-backup-en] the backup level, destination, reasons and the phrases of the codes', () => {
    expect(backup.BACKUP_LEVEL_LABEL).toEqual({ ok: 'All good', warning: 'Warning', error: 'Error' });
    expect(backup.BACKUP_DESTINATION_LABEL).toEqual({ folder: 'Local folder', s3: 'S3 bucket' });
    expect(backup.BACKUP_REASON_TEXT.backup_overdue).toBe('The last successful backup is more than 36 hours old.');
    expect(backup.backupErrorText('timeout')).toBe('The destination took too long to respond. Try again.');
    expect(backup.backupErrorText('not_a_code')).toBe("Couldn't finish. Code: not_a_code");
    expect(backup.backupValidationText({ status: 'failed', requestedAt: null, validatedAt: null, errorCode: null })).toBe('The validation failed.');
    expect(backup.backupFieldError('secretAccessKey', 'required')).toBe(
      'Enter the secret again: the saved one only works for the same endpoint, bucket, and key.',
    );
    expect(backup.backupFieldError('accessKeyId', 'invalid')).toBe('The access key ID has an invalid format.');
  });

  it('[i18n:ai-backup-en] the notice counts the other warnings with 1 and 2', () => {
    expect(m.backup.bannerText({ reason: 'The backup service is stopped.', others: 0 })).toBe('The backup service is stopped.');
    expect(m.backup.bannerText({ reason: 'The backup service is stopped.', others: 1 })).toBe('The backup service is stopped. There is 1 more warning.');
    expect(m.backup.bannerText({ reason: 'The backup service is stopped.', others: 2 })).toBe('The backup service is stopped. There are 2 more warnings.');
  });

  it('[i18n:ai-backup-en] the folder names keep the rules and the texts of each mistake', () => {
    expect(backup.checkNewFolderName('', '')).toEqual({ ok: false, error: 'Enter the subfolder name.' });
    expect(backup.checkNewFolderName('', 'a/b')).toEqual({ ok: false, error: "The name can't contain slashes. To go into another folder, open it in the list." });
    expect(backup.checkNewFolderName('', 'a..b')).toEqual({ ok: false, error: "The name can't contain two periods in a row." });
    expect(backup.checkNewFolderName('', 'x'.repeat(101))).toEqual({ ok: false, error: 'The name can be up to 100 characters.' });
    expect(backup.checkNewFolderName('', 'Photos')).toEqual({ ok: true, path: 'Photos' });
    expect(backup.BACKUP_FOLDER_ROOT_TEXT).toBe('Root folder');
  });
});
