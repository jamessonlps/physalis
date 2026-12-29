import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { normalizeAiAppModels, parseCredentialProvider, parseCredentialSecret, sameAppModels } from './ai-settings.ts';

function failureOf(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

const issues = (fn: () => unknown) => failureOf(fn);

describe('rules of the AI settings', () => {
  it('[core:ai-config-rules] the provider of the path: the four real ones pass, the fake ones are `provider_without_credential`, and the unknown one comes from zod', () => {
    for (const provider of ['anthropic', 'openai', 'google', 'ollama']) expect(parseCredentialProvider(provider)).toBe(provider);
    expect(issues(() => parseCredentialProvider('fake'))).toMatchObject({ error: { kind: 'validation', issues: [{ path: ['provider'], code: 'provider_without_credential' }] } });
    expect(issues(() => parseCredentialProvider('fake_local'))).toMatchObject({ error: { issues: [{ path: ['provider'], code: 'provider_without_credential' }] } });
    expect(issues(() => parseCredentialProvider('other'))).toMatchObject({ error: { issues: [{ path: ['provider'], code: 'invalid_value' }] } });
  });

  it('[core:ai-config-rules] the key is `\\S{1,512}` and the Ollama address is http or https up to 2048; the error never carries the value', () => {
    const key = `k-${randomUUID()}`;
    expect(parseCredentialSecret('openai', { secret: key })).toBe(key);
    expect(parseCredentialSecret('ollama', { secret: 'http://user:password@127.0.0.1:11434' })).toBe('http://user:password@127.0.0.1:11434');
    expect(parseCredentialSecret('ollama', { secret: 'https://ollama.local' })).toBe('https://ollama.local');

    const refused: Array<[Parameters<typeof parseCredentialSecret>[0], string, string]> = [
      ['anthropic', `with space ${key}`, 'invalid_key'],
      ['google', 'k'.repeat(513), 'invalid_key'],
      ['ollama', `ftp://password-${key}@host`, 'invalid_url'],
      ['ollama', `not-a-url-${key}`, 'invalid_url'],
    ];
    for (const [provider, secret, code] of refused) {
      const failure = issues(() => parseCredentialSecret(provider, { secret }));
      expect(failure).toMatchObject({ error: { kind: 'validation', issues: [{ path: ['secret'], code }] } });
      expect(JSON.stringify(failure)).not.toContain(key);
    }
    expect(issues(() => parseCredentialSecret('openai', { secret: '' }))).toMatchObject({ error: { issues: [{ path: ['secret'], code: 'too_small' }] } });
    expect(issues(() => parseCredentialSecret('ollama', { secret: `http://host/${'a'.repeat(2048)}` }))).toMatchObject({ error: { issues: [{ path: ['secret'], code: 'too_big' }] } });
    expect(JSON.stringify(issues(() => parseCredentialSecret('openai', { secret: key, extra: key })))).not.toContain(key);
  });

  it('[core:secret-size-in-domain] what the database would refuse becomes 422 in the domain: more than 4096 bytes in UTF-8, space or line break at the ends and control characters, without trimming', () => {
    const host = `ollama-${randomUUID()}.local`;
    const multibyte = `http://${host}/${'€'.repeat(1400)}`;
    expect(multibyte.length).toBeLessThanOrEqual(2048);
    expect(Buffer.byteLength(multibyte, 'utf8')).toBeGreaterThan(4096);
    const refusedUrls = [multibyte, ` http://${host}`, `http://${host}\n`, `\thttp://${host}`, `http://${host}/a\u0000b`, `http://${host}/a b`];
    for (const secret of refusedUrls) {
      const failure = issues(() => parseCredentialSecret('ollama', { secret }));
      expect(failure).toMatchObject({ error: { kind: 'validation', issues: [{ path: ['secret'], code: 'invalid_url' }] } });
      expect(JSON.stringify(failure)).not.toContain(host);
    }
    const key = `k-${randomUUID()}`;
    for (const secret of [`${key}\u0007`, `\u0000${key}`, `${key}\u007f`]) {
      expect(issues(() => parseCredentialSecret('anthropic', { secret }))).toMatchObject({ error: { issues: [{ path: ['secret'], code: 'invalid_key' }] } });
    }
    expect(parseCredentialSecret('anthropic', { secret: '€'.repeat(512) })).toBe('€'.repeat(512));
    expect(parseCredentialSecret('ollama', { secret: `http://${host}/${'é'.repeat(1000)}` })).toContain(host);
  });

  it('[core:ai-config-rules] the model choice is normalized and compared field by field', () => {
    const chosen = normalizeAiAppModels({ cloud: { provider: 'anthropic', model: ' claude-haiku-5-5 ' }, local: null });
    expect(chosen).toEqual({ cloud: { provider: 'anthropic', model: 'claude-haiku-5-5' }, local: null });
    expect(issues(() => normalizeAiAppModels({ cloud: null }))).toMatchObject({ error: { issues: [{ path: ['local'] }] } });

    const none = { cloud: null, local: null };
    const local = { cloud: null, local: { provider: 'ollama' as const, model: 'llama' } };
    expect(sameAppModels(chosen, { cloud: { provider: 'anthropic', model: 'claude-haiku-5-5' }, local: null })).toBe(true);
    expect(sameAppModels(none, none)).toBe(true);
    expect(sameAppModels(chosen, none)).toBe(false);
    expect(sameAppModels(none, chosen)).toBe(false);
    expect(sameAppModels(chosen, { cloud: { provider: 'openai', model: 'claude-haiku-5-5' }, local: null })).toBe(false);
    expect(sameAppModels(chosen, { cloud: { provider: 'anthropic', model: 'other' }, local: null })).toBe(false);
    expect(sameAppModels(local, { cloud: null, local: { provider: 'ollama', model: 'llama' } })).toBe(true);
    expect(sameAppModels(local, none)).toBe(false);
  });
});
