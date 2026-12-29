import { randomUUID } from 'node:crypto';
import { DEFAULT_BRAIN_ABILITIES, SpaceId, type AiTaskContext, type ReserveAiCallInput } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { runDescription, type AppActionBase } from './app-actions.ts';
import { CATALOG, CLAUDE_EFFORTS, GEMINI_THINKING_LEVELS, catalogModel, estimateCostMicros, generationProviderOptions } from './catalog.ts';
import { runChatAnswer, type ChatRunOptions } from './chat-run.ts';
import { readAiEnv } from './env.ts';
import type { AiBudgetPort } from './guarded-call.ts';
import { createAiRuntime } from './runtime.ts';

const KEY = 'random-key-7be03d52';
const SPACE = SpaceId.parse(randomUUID());

const task: AiTaskContext = {
  spaceId: SPACE,
  localOnly: false,
  title: 'Fix the login',
  taskType: 'bug',
  description: "I can't sign in",
  parentTitle: null,
  subtasks: [],
  checklist: [],
  comments: [],
  counts: { subtasks: 0, checklist: 0, comments: 0 },
};

function memoryBudget() {
  const reserved: ReserveAiCallInput[] = [];
  const port: AiBudgetPort = {
    reserveAiCall: (_context, input) => {
      reserved.push(input);
      return Promise.resolve({ usageId: input.callId, provider: input.provider, day: '2026-11-21', reservedMicros: input.estimateMicros, expiresAt: '2026-11-21T12:03:00.000Z' });
    },
    settleAiCall: (_context, usageId, input) => Promise.resolve({ usageId, state: 'settled', chargedMicros: input.costMicros }),
    releaseAiCall: (_context, usageId) => Promise.resolve({ usageId, state: 'released' }),
  };
  return { port, reserved };
}

const Body = z.looseObject({ model: z.string(), max_tokens: z.number(), output_config: z.looseObject({ effort: z.string().optional() }).optional() });

function anthropicFetch(text: string) {
  const bodies: z.infer<typeof Body>[] = [];
  const message = { id: 'msg_1', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 40, output_tokens: 1 } };
  const sse = (events: readonly { readonly type: string }[]) => events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
  const fetchFn: typeof fetch = (_url, init) => {
    const raw = z.string().parse(init?.body);
    bodies.push(Body.parse(JSON.parse(raw)));
    const streaming = z.looseObject({ stream: z.boolean().optional() }).parse(JSON.parse(raw)).stream === true;
    if (!streaming) {
      return Promise.resolve(Response.json({ ...message, content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 40, output_tokens: 12 } }));
    }
    const events = [
      { type: 'message_start', message },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 12 } },
      { type: 'message_stop' },
    ];
    return Promise.resolve(new Response(sse(events), { headers: { 'content-type': 'text/event-stream' } }));
  };
  return { fetchFn, bodies };
}

const GoogleBody = z.looseObject({
  generationConfig: z.looseObject({
    maxOutputTokens: z.number().optional(),
    thinkingConfig: z.looseObject({ thinkingLevel: z.string().optional() }).optional(),
  }),
});

function googleFetch(text: string) {
  const requests: { readonly url: string; readonly body: z.infer<typeof GoogleBody> }[] = [];
  const chunk = {
    candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 12, totalTokenCount: 52 },
  };
  const fetchFn: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    requests.push({ url, body: GoogleBody.parse(JSON.parse(z.string().parse(init?.body))) });
    if (!url.includes(':streamGenerateContent')) return Promise.resolve(Response.json(chunk));
    return Promise.resolve(new Response(`data: ${JSON.stringify(chunk)}\n\n`, { headers: { 'content-type': 'text/event-stream' } }));
  };
  return { fetchFn, requests };
}

const KEY_VARIABLE = { anthropic: 'ANTHROPIC_API_KEY', google: 'GOOGLE_GENERATIVE_AI_API_KEY' } as const;

const realRuntime = (provider: 'anthropic' | 'google', fetchFn: typeof fetch) => createAiRuntime({ env: readAiEnv({ [KEY_VARIABLE[provider]]: KEY }), fetch: fetchFn });

async function runAction(provider: 'anthropic' | 'google', model: string, fetchFn: typeof fetch) {
  const { port, reserved } = memoryBudget();
  const base: AppActionBase = { runtime: realRuntime(provider, fetchFn), budget: port, context: { workspaceId: randomUUID(), actorId: randomUUID() }, choice: { provider, model }, spaceId: SPACE, language: 'en' };
  await runDescription(base, task);
  return reserved;
}

async function runChat(provider: 'anthropic' | 'google', model: string, fetchFn: typeof fetch) {
  const { port } = memoryBudget();
  const options: ChatRunOptions = {
    runtime: realRuntime(provider, fetchFn),
    budget: port,
    context: { workspaceId: randomUUID(), actorId: randomUUID() },
    provider,
    model,
    question: 'How is the work going?',
    history: [],
    contextSources: [],
    port: {
      search: () => Promise.resolve([]),
      readItem: () => Promise.resolve(null),
      listTasks: () => Promise.resolve(null),
      getContext: () => Promise.resolve(null),
      proposalList: () => Promise.resolve(null),
    proposalFiles: () => Promise.resolve([]),
    proposalStatus: () => Promise.resolve(null),
      session: () => Promise.resolve({ person: { name: 'Bia', actorId: randomUUID() }, workspaceName: 'Studio', page: null }),
      listLists: () => Promise.resolve({ lists: [], more: 0 }),
      updateTask: () => Promise.reject(new Error('no editing in this test')),
      attachFile: () => Promise.reject(new Error('no attachment in this test')),
      editDoc: () => Promise.reject(new Error('no doc editing in this test')),
      linkDoc: () => Promise.reject(new Error('no doc linking in this test')),
      unlinkDoc: () => Promise.reject(new Error('no doc linking in this test')),
      docAction: () => Promise.reject(new Error('no doc action in this test')),
      listDocs: () => Promise.resolve([]),
      listHierarchy: () => Promise.resolve({ nodes: [], truncated: false }),
      structureAction: () => Promise.resolve({ kind: 'not_found', resource: 'space' }),
    },
    timeZone: 'America/Sao_Paulo',
    locale: 'en',
    abilities: DEFAULT_BRAIN_ABILITIES,
    emit: () => undefined,
  };
  return runChatAnswer(options);
}

async function describeWith(model: string) {
  const api = anthropicFetch('{"markdown":"Text"}');
  const reserved = await runAction('anthropic', model, api.fetchFn);
  return { bodies: api.bodies, reserved };
}

async function chatWith(model: string) {
  const api = anthropicFetch('All good.');
  const result = await runChat('anthropic', model, api.fetchFn);
  return { bodies: api.bodies, result };
}

async function describeWithGemini(model: string) {
  const api = googleFetch('{"markdown":"Text"}');
  const reserved = await runAction('google', model, api.fetchFn);
  return { requests: api.requests, reserved };
}

async function chatWithGemini(model: string) {
  const api = googleFetch('All good.');
  const result = await runChat('google', model, api.fetchFn);
  return { requests: api.requests, result };
}

describe('model effort in the catalog', () => {
  it('[ai:model-effort] the catalog gives `xhigh` to Haiku 5.5 and nothing to the other models, and only the Anthropic ones can have effort', () => {
    expect(catalogModel('anthropic', 'claude-haiku-5-5')?.effort).toBe('xhigh');
    const withEffort = CATALOG.flatMap((provider) => provider.models.filter((model) => model.effort !== undefined).map((model) => `${provider.id}/${model.id}`));
    expect(withEffort).toEqual(['anthropic/claude-haiku-5-5']);
    for (const provider of CATALOG) {
      for (const model of provider.models) {
        if (model.effort !== undefined) expect(provider.id).toBe('anthropic');
        expect(model.effort === undefined || CLAUDE_EFFORTS.includes(model.effort)).toBe(true);
      }
    }
  });

  it('[ai:model-effort] the Haiku output cap is 32,768, the one of the other chat models does not change, and the reservation estimate uses the model cap', () => {
    const haiku = catalogModel('anthropic', 'claude-haiku-5-5');
    const sonnet = catalogModel('anthropic', 'claude-sonnet-5-5');
    if (haiku === undefined || sonnet === undefined) throw new Error('no model');
    expect(haiku.maxOutputTokens).toBe(32_768);
    expect(sonnet.maxOutputTokens).toBe(8192);
    expect(catalogModel('openai', 'gpt-6-luna')?.maxOutputTokens).toBe(8192);
    expect(estimateCostMicros(haiku, 300)).toBe(Math.ceil((100 * 100_000 + 32_768 * 500_000) / 1_000_000));
  });

  it('[ai:model-effort] the providerOptions exist only for the model with effort, and carry its effort', () => {
    const haiku = catalogModel('anthropic', 'claude-haiku-5-5');
    const sonnet = catalogModel('anthropic', 'claude-sonnet-5-5');
    if (haiku === undefined || sonnet === undefined) throw new Error('no model');
    expect(generationProviderOptions(haiku)).toEqual({ anthropic: { effort: 'xhigh' } });
    expect(generationProviderOptions(sonnet)).toBeUndefined();
  });

  it('[ai:model-effort] the AI action reserves by the Haiku cap of 32,768, and the Sonnet reservation follows its own cap', async () => {
    const haiku = await describeWith('claude-haiku-5-5');
    const sonnet = await describeWith('claude-sonnet-5-5');
    const haikuModel = catalogModel('anthropic', 'claude-haiku-5-5');
    if (haikuModel === undefined) throw new Error('no model');
    expect(haiku.bodies[0]?.max_tokens).toBe(32_768);
    expect(sonnet.bodies[0]?.max_tokens).toBe(8192);
    expect(haiku.reserved[0]?.estimateMicros).toBeGreaterThanOrEqual(Math.ceil((32_768 * haikuModel.outputMicrosPerMTok) / 1_000_000));
  });

  it('[ai:model-effort] the chat and the actions send the effort only to the model that has it', async () => {
    const [actionHaiku, actionSonnet, chatHaiku, chatSonnet] = await Promise.all([
      describeWith('claude-haiku-5-5'),
      describeWith('claude-sonnet-5-5'),
      chatWith('claude-haiku-5-5'),
      chatWith('claude-sonnet-5-5'),
    ]);
    expect(chatHaiku.result.status).toBe('done');
    expect(chatSonnet.result.status).toBe('done');
    for (const sent of [actionHaiku.bodies, chatHaiku.bodies]) {
      expect(sent.length).toBeGreaterThan(0);
      for (const body of sent) expect(body.output_config?.effort).toBe('xhigh');
    }
    for (const sent of [actionSonnet.bodies, chatSonnet.bodies]) {
      expect(sent.length).toBeGreaterThan(0);
      for (const body of sent) expect(body.output_config?.effort).toBeUndefined();
    }
  });
});

describe('effort in the body of the request to the provider', () => {
  it('[ai:request-effort] the HTTP body of the request to Haiku 5.5 carries output_config.effort = "xhigh" (AI action and chat), and the one for Sonnet carries no effort', async () => {
    const haiku = await describeWith('claude-haiku-5-5');
    expect(haiku.bodies).toHaveLength(1);
    expect(haiku.bodies[0]).toMatchObject({ model: 'claude-haiku-5-5', output_config: { effort: 'xhigh' } });

    const sonnet = await describeWith('claude-sonnet-5-5');
    expect(sonnet.bodies).toHaveLength(1);
    expect(sonnet.bodies[0]?.model).toBe('claude-sonnet-5-5');
    expect(sonnet.bodies[0]?.output_config?.effort).toBeUndefined();

    const chatHaiku = await chatWith('claude-haiku-5-5');
    expect(chatHaiku.bodies[0]).toMatchObject({ model: 'claude-haiku-5-5', output_config: { effort: 'xhigh' } });
    const chatSonnet = await chatWith('claude-sonnet-5-5');
    expect(chatSonnet.bodies[0]?.output_config?.effort).toBeUndefined();
  });
});

describe('Gemini thinking level in the catalog', () => {
  it('[ai:model-thinking-level] the catalog gives `high` to Gemini 4 Hydrogen and to no other model, and only the Google ones can have a thinking level', () => {
    expect(catalogModel('google', 'gemini-4-hydrogen')?.thinkingLevel).toBe('high');
    const withLevel = CATALOG.flatMap((provider) => provider.models.filter((model) => model.thinkingLevel !== undefined).map((model) => `${provider.id}/${model.id}`));
    expect(withLevel).toEqual(['google/gemini-4-hydrogen']);
    for (const provider of CATALOG) {
      for (const model of provider.models) {
        if (model.thinkingLevel !== undefined) expect(provider.id).toBe('google');
        expect(model.thinkingLevel === undefined || GEMINI_THINKING_LEVELS.includes(model.thinkingLevel)).toBe(true);
        expect(model.effort !== undefined && model.thinkingLevel !== undefined).toBe(false);
      }
    }
  });

  it('[ai:model-thinking-level] the output cap of both Gemini 4 is 16,384, and the providerOptions carry the level only for Hydrogen', () => {
    const hydrogen = catalogModel('google', 'gemini-4-hydrogen');
    const neon = catalogModel('google', 'gemini-4-neon');
    if (hydrogen === undefined || neon === undefined) throw new Error('no model');
    expect([hydrogen.maxOutputTokens, neon.maxOutputTokens]).toEqual([16_384, 16_384]);
    expect(generationProviderOptions(hydrogen)).toEqual({ google: { thinkingConfig: { thinkingLevel: 'high' } } });
    expect(generationProviderOptions(neon)).toBeUndefined();
    expect(estimateCostMicros(hydrogen, 300)).toBe(Math.ceil((100 * 1_500_000 + 16_384 * 7_500_000) / 1_000_000));
  });
});

describe('thinking level in the body of the request to Gemini', () => {
  it('[ai:request-thinking-level] the HTTP body of the request to Gemini 4 Hydrogen carries generationConfig.thinkingConfig.thinkingLevel = "high" (AI action and chat), and the one for Neon carries no level', async () => {
    const hydrogen = await describeWithGemini('gemini-4-hydrogen');
    expect(hydrogen.requests.map((request) => request.url)).toEqual(['https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent']);
    expect(hydrogen.requests[0]?.body.generationConfig).toMatchObject({ maxOutputTokens: 16_384, thinkingConfig: { thinkingLevel: 'high' } });
    expect(hydrogen.reserved[0]?.estimateMicros).toBeGreaterThanOrEqual(Math.ceil((16_384 * 7_500_000) / 1_000_000));

    const neon = await describeWithGemini('gemini-4-neon');
    expect(neon.requests.map((request) => request.url)).toEqual(['https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent']);
    expect(neon.requests[0]?.body.generationConfig.maxOutputTokens).toBe(16_384);
    expect(neon.requests[0]?.body.generationConfig.thinkingConfig).toBeUndefined();

    const chatHydrogen = await chatWithGemini('gemini-4-hydrogen');
    expect(chatHydrogen.result.status).toBe('done');
    expect(chatHydrogen.requests[0]?.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:streamGenerateContent?alt=sse');
    expect(chatHydrogen.requests[0]?.body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'high' });

    const chatNeon = await chatWithGemini('gemini-4-neon');
    expect(chatNeon.result.status).toBe('done');
    expect(chatNeon.requests[0]?.body.generationConfig.thinkingConfig).toBeUndefined();
  });
});
