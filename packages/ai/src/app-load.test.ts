import type { LanguageModelV4Prompt, LanguageModelV4StreamPart } from '@ai-sdk/provider';
import { describe, expect, it } from 'vitest';
import * as appActions from './app-actions.ts';
import { AiOutputError as FromOutput } from './app-output.ts';
import { appSystemPrompt } from './app-prompts.ts';
import { fakeAppAnswer } from './fake-app.ts';
import { createFakeProvider } from './fake.ts';
import { AiOutputError, loadAppActions } from './index.ts';

const TASK = JSON.stringify({ title: 'Fix the login', taskType: 'bug', parentTitle: null, subtasks: [], checklist: [] });
const prompt: LanguageModelV4Prompt = [
  { role: 'system', content: appSystemPrompt('subtasks') },
  { role: 'user', content: [{ type: 'text', text: TASK }] },
];

async function streamedText(parts: ReadableStream<LanguageModelV4StreamPart>): Promise<string> {
  let text = '';
  for await (const part of parts) if (part.type === 'text-delta') text += part.delta;
  return text;
}

describe('[api:ai-app-outside-startup] the app actions on demand', () => {
  it('loadAppActions returns the actions module itself, with the four functions', async () => {
    const loaded = await loadAppActions();

    expect(loaded).toBe(appActions);
    expect([loaded.runDescription, loaded.runSubtasks, loaded.runFilter, loaded.selectAppModel].every((fn) => typeof fn === 'function')).toBe(true);
  });

  it('the AiOutputError of the index is the same as in app-output, with the code and the fixed message from before', () => {
    const error = new AiOutputError();

    expect(FromOutput).toBe(AiOutputError);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ name: 'AiOutputError', code: 'invalid_output', message: 'the model response does not follow the requested format' });
  });

  it('the fake provider answers the app actions with the same JSON in generate and in stream, and an aborted request fails', async () => {
    const model = createFakeProvider({ kind: 'cloud' }).languageModel('fake-chat');
    const expected = fakeAppAnswer(appSystemPrompt('subtasks'), TASK);

    expect(expected).not.toBeNull();
    const generated = await model.doGenerate({ prompt });
    expect(generated.content).toEqual([{ type: 'text', text: expected }]);
    expect(await streamedText((await model.doStream({ prompt })).stream)).toBe(expected);

    const controller = new AbortController();
    controller.abort();
    await expect(model.doGenerate({ prompt, abortSignal: controller.signal })).rejects.toThrow();
    await expect(model.doStream({ prompt, abortSignal: controller.signal })).rejects.toThrow();
  });
});
