import { it, expect, describe } from 'vitest';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { setAiCredential, removeAiCredential, setAiAppModels } from '../endpoints/ai';
import { aiSettingsFailureOf, aiSettingsFailureText } from './ai';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

interface Call {
  method: string;
  url: string;
  body: unknown;
  key: string | null;
}

function recordingClient(...replies: Response[]) {
  const calls: Call[] = [];
  let keys = 0;
  const api = createApiClient({
    createKey: () => `key-${String((keys += 1))}`,
    wait: () => Promise.resolve(),
    fetch: (input, init) => {
      calls.push({
        method: init?.method ?? 'GET',
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        key: new Headers(init?.headers).get('Idempotency-Key'),
      });
      const reply = replies.shift();
      return reply === undefined ? Promise.reject(new Error('request beyond what was expected')) : Promise.resolve(reply);
    },
  });
  return { api, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('should reject');
}

describe('AI in "Settings": the actions’ key and model', () => {
  const SECRET = 'sk-ant-random-key-9f3a1c7e5b2d';
  const ISSUE = (code: string) => ({ error: { code: 'validation', message: 'x', traceId: TRACE, details: { issues: [{ path: ['body', 'secret'], code }] } } });

  it('[web-api:ai-key-client] the 503 error without the secrets key and the 422s for key and address become a typed reason, and nothing from the error or the sentence carries the secret', async () => {
    const unavailable = json(503, { error: { code: 'unavailable', message: 'x', traceId: TRACE, details: { issues: [{ path: ['SECRETS_KEY'], code: 'secrets_unavailable' }] } } });
    const sec = recordingClient(unavailable, unavailable.clone(), unavailable.clone());
    const error503 = await rejectionOf(setAiCredential(sec.api, WS, 'anthropic', SECRET));
    expect(error503).toBeInstanceOf(ApiError);
    expect(aiSettingsFailureOf(error503)).toEqual({ reason: 'secrets-unavailable' });
    expect(new Set(sec.calls.map((call) => call.key)).size).toBe(1);

    const invalidKey = await rejectionOf(setAiCredential(recordingClient(json(422, ISSUE('invalid_key'))).api, WS, 'anthropic', SECRET));
    expect(aiSettingsFailureOf(invalidKey)).toEqual({ reason: 'invalid-key' });
    const invalidUrl = await rejectionOf(setAiCredential(recordingClient(json(422, ISSUE('invalid_url'))).api, WS, 'ollama', 'localhost:11434'));
    expect(aiSettingsFailureOf(invalidUrl)).toEqual({ reason: 'invalid-url' });

    for (const error of [error503, invalidKey, invalidUrl]) {
      expect(JSON.stringify(error)).not.toContain(SECRET);
      expect(String(error)).not.toContain(SECRET);
      expect(error instanceof Error ? error.message : '').not.toContain(SECRET);
    }
    for (const reason of ['secrets-unavailable', 'invalid-key', 'invalid-url'] as const) {
      expect(aiSettingsFailureText({ reason }, 'save-credential')).not.toContain(SECRET);
    }
  });

  it('[web-api:ai-key-client] the sentences for each reason say what to do, and the rest uses the write’s generic sentence with the trace', () => {
    expect(aiSettingsFailureText({ reason: 'secrets-unavailable' }, 'save-credential')).toBe(
      'The secrets key is missing on the server, so nothing was saved. Generate it with pnpm run prod:keys and restart the app.',
    );
    expect(aiSettingsFailureText({ reason: 'invalid-key' }, 'save-credential')).toBe("The key doesn't look valid. It can't contain spaces and can be up to 512 characters long.");
    expect(aiSettingsFailureText({ reason: 'invalid-url' }, 'save-credential')).toBe('The address must start with http:// or https://.');
    expect(aiSettingsFailureText({ reason: 'model-unavailable' }, 'models')).toBe("The chosen model isn't available. Refresh the page and choose again.");
    expect(aiSettingsFailureText({ reason: 'not-found' }, 'remove-credential')).toBe("The workspace wasn't found. Nothing was changed. Refresh the page and try again.");
    expect(aiSettingsFailureText({ reason: 'failed', traceId: TRACE }, 'save-credential')).toBe(`Couldn't save the key. Nothing was changed. Try again. Trace ID: ${TRACE}`);
    expect(aiSettingsFailureText({ reason: 'failed', traceId: null }, 'remove-credential')).toBe("Couldn't remove the key. Nothing was changed. Try again.");
    expect(aiSettingsFailureText({ reason: 'failed', traceId: null }, 'models')).toBe("Couldn't save the model. Nothing was changed. Try again.");
  });

  it('[web-api:ai-key-client] a 503 from the database, a 422 of another field and an error that is not from the API stay as a generic failure; the 404 and the 403 keep their kind', async () => {
    const plain503 = await rejectionOf(setAiCredential(recordingClient(...Array.from({ length: 3 }, () => json(503, { error: { code: 'unavailable', message: 'x', traceId: TRACE } }))).api, WS, 'openai', SECRET));
    expect(aiSettingsFailureOf(plain503)).toEqual({ reason: 'failed', traceId: TRACE });
    const other422 = await rejectionOf(setAiCredential(recordingClient(json(422, ISSUE('too_big'))).api, WS, 'openai', SECRET));
    expect(aiSettingsFailureOf(other422)).toEqual({ reason: 'failed', traceId: TRACE });
    expect(aiSettingsFailureOf(new Error('x'))).toEqual({ reason: 'failed', traceId: null });
    const notFound = await rejectionOf(removeAiCredential(recordingClient(json(404, { error: { code: 'not_found', message: 'x', traceId: TRACE, details: { resource: 'workspace' } } })).api, WS, 'openai'));
    expect(aiSettingsFailureOf(notFound)).toEqual({ reason: 'not-found' });
    const forbidden = await rejectionOf(removeAiCredential(recordingClient(json(403, { error: { code: 'forbidden', message: 'x', traceId: TRACE } })).api, WS, 'openai'));
    expect(aiSettingsFailureOf(forbidden)).toEqual({ reason: 'failed', traceId: TRACE });
  });

  it('[web-api:ai-models-client] the 422 for an unavailable model becomes the screen’s reason', async () => {
    const error = await rejectionOf(setAiAppModels(recordingClient(json(422, ISSUE('model_not_available'))).api, WS, { cloud: { providerId: 'anthropic', modelId: 'retired' }, local: null }));
    expect(aiSettingsFailureOf(error)).toEqual({ reason: 'model-unavailable' });
  });
});
