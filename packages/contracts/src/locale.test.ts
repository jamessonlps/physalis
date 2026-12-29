import { describe, expect, it } from 'vitest';
import { AuthUser, DEFAULT_LOCALE, FirstAccessInput, Locale, LOCALES, UpdateProfileInput } from './index.ts';

const ID = '019a0000-0000-7000-8000-000000000001';

describe('[contracts:locale] the interface language', () => {
  it('[contracts:locale] accepts en and pt-BR, nothing else, and the default is en', () => {
    expect(LOCALES).toEqual(['en', 'pt-BR']);
    expect(DEFAULT_LOCALE).toBe('en');
    expect(LOCALES.map((locale) => Locale.parse(locale))).toEqual(['en', 'pt-BR']);
    for (const other of ['pt', 'pt-br', 'EN', 'fr', '', null, undefined]) expect(Locale.safeParse(other).success).toBe(false);
  });

  it('[contracts:locale] is required in the user, optional in the profile change and defaulted in the first access', () => {
    const user = { id: ID, email: 'dev@physalis.local', timezone: 'UTC' };
    expect(AuthUser.safeParse(user).success).toBe(false);
    expect(AuthUser.parse({ ...user, locale: 'pt-BR' }).locale).toBe('pt-BR');
    expect(UpdateProfileInput.parse({ name: 'Ana' })).not.toHaveProperty('locale');
    expect(UpdateProfileInput.parse({ locale: 'pt-BR' })).toEqual({ locale: 'pt-BR' });
    const first = { name: 'Ana', email: 'ana@example.test', password: 'x'.repeat(12), workspaceName: 'Home', timezone: 'UTC' };
    expect(FirstAccessInput.parse(first).locale).toBe('en');
    expect(FirstAccessInput.parse({ ...first, locale: 'pt-BR' }).locale).toBe('pt-BR');
    expect(FirstAccessInput.safeParse({ ...first, locale: 'fr' }).success).toBe(false);
  });
});
