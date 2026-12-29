import { forceLocale } from '@physalis/i18n/testing';
import { describe, expect, it } from 'vitest';

forceLocale('en');
const ai = await import('./ai');
const folder = await import('./backup-folder-browser');

describe('[i18n:ai-backup-en] the presenters of AI settings and backup folders in English', () => {
  it('[i18n:ai-backup-en] a refused write says what did not change, by the code the server gave', () => {
    expect(ai.aiSettingsFailureText({ reason: 'secrets-unavailable' }, 'save-credential')).toBe(
      'The secrets key is missing on the server, so nothing was saved. Generate it with pnpm run prod:keys and restart the app.',
    );
    expect(ai.aiSettingsFailureText({ reason: 'invalid-url' }, 'save-credential')).toBe('The address must start with http:// or https://.');
    expect(ai.aiSettingsFailureText({ reason: 'not-found' }, 'models')).toBe(
      "The workspace wasn't found. Nothing was changed. Refresh the page and try again.",
    );
    expect(ai.aiSettingsFailureText({ reason: 'invalid-key' }, 'save-credential')).toBe(
      "The key doesn't look valid. It can't contain spaces and can be up to 512 characters long.",
    );
    expect(ai.aiSettingsFailureText({ reason: 'model-unavailable' }, 'models')).toBe(
      "The chosen model isn't available. Refresh the page and choose again.",
    );
  });

  it('[i18n:ai-backup-en] a failed write names what it tried to do, with the trace with and without one', () => {
    expect(ai.aiSettingsFailureText({ reason: 'failed', traceId: 'trace-1' }, 'save-credential')).toBe(
      "Couldn't save the key. Nothing was changed. Try again. Trace ID: trace-1",
    );
    expect(ai.aiSettingsFailureText({ reason: 'failed', traceId: null }, 'models')).toBe("Couldn't save the model. Nothing was changed. Try again.");
    expect(ai.aiSettingsFailureText({ reason: 'failed', traceId: null }, 'remove-credential')).toBe("Couldn't remove the key. Nothing was changed. Try again.");
    expect(ai.aiSettingsFailureText({ reason: 'failed', traceId: null }, 'brain-ability')).toBe(
      "Couldn't save what Brain can do. Nothing was changed. Try again.",
    );
  });

  it('[i18n:ai-backup-en] the backup folder browser has its own phrases in English', () => {
    expect(folder.FOLDER_BROWSER_TEXT.noRoot).toBe("The backup root isn't mounted in this installation. The folder is the root mounted by pnpm run prod:up.");
    expect(folder.FOLDER_BROWSER_TEXT.unreadable).toBe("Couldn't read this folder. Choose another one or check its permissions on the computer.");
    expect(folder.FOLDER_BROWSER_TEXT.notFound).toContain('only created when the destination is validated');
    expect(folder.folderBrowserMessage(new TypeError('x'))).toBe("Couldn't open the folder. Try again.");
  });
});
