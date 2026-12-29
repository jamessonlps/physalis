import { describe, expect, test } from 'vitest';

import { loadCatalog } from './catalog.ts';
import { LOCALES } from './locales.ts';

const SAMPLES: unknown[] = [0, 1, 2, '2', 'trace-1', null, ['a', 'b']];

function textsOf(message: unknown): string[] {
  if (typeof message === 'string') return [message];
  if (typeof message !== 'function') throw new TypeError('a message is a string or a function');
  return SAMPLES.flatMap((sample) => {
    const text: unknown = Reflect.apply(message, undefined, [new Proxy({}, { get: () => sample })]);
    return typeof text === 'string' ? [text] : [];
  });
}

describe('[i18n:ai-backup-en] the messages of AI settings and backup in both languages', () => {
  test.each(['en', 'pt-BR'] as const)('[i18n:ai-backup-en] every message of ai-settings and backup renders text in %s', async (locale) => {
    const catalog = await loadCatalog(LOCALES[locale], LOCALES.en);
    for (const area of ['aiSettings', 'backup'] as const) {
      for (const [key, message] of Object.entries(catalog[area])) {
        const texts = textsOf(message);
        expect(texts.length, `${area}.${key}`).toBeGreaterThan(0);
        expect(
          texts.filter((text) => text.trim() === ''),
          `${area}.${key}`,
        ).toEqual([]);
      }
    }
  });

  test('[i18n:ai-backup-en] the master key, restore and data loss texts keep the same meaning in both languages', async () => {
    const english = await loadCatalog(LOCALES.en, LOCALES.en);
    const portuguese = await loadCatalog(LOCALES['pt-BR'], LOCALES.en);
    expect(english.backup.errWrongKey).toBe("The master key doesn't open this backup file.");
    expect(portuguese.backup.errWrongKey).toBe('A chave mestra não abre este arquivo de backup.');
    expect(english.backup.errMasterKeyUnreadable).toBe("The backup service couldn't read the master key.");
    expect(portuguese.backup.errMasterKeyUnreadable).toBe('O serviço de backup não conseguiu ler a chave mestra.');
    expect(english.aiSettings.removeKeyText({ name: 'Anthropic' })).toContain('is deleted');
    expect(portuguese.aiSettings.removeKeyText({ name: 'Anthropic' })).toContain('é apagada');
    expect(english.backup.errGeneric({ code: 'x' })).toBe("Couldn't finish. Code: x");
    expect(portuguese.backup.errGeneric({ code: 'x' })).toBe('Não foi possível concluir. Código: x');
  });
});
