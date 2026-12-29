import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createTestMcp, post } from '../test-kit/harness.ts';

const PORTUGUESE_ACCENT = /[áàâãéêíóôõúüçÁÀÂÃÉÊÍÓÔÕÚÜÇ]/;
const OLD_SCREEN_NAMES = [
  'Aprovações',
  'Arquivadas',
  'Lixeira',
  'Só local',
  'Configurações',
  'Meu trabalho',
  'Importações',
  'Espaços',
  'Favoritos',
  'Etiquetas',
  'Campos personalizados',
  'Não iniciado',
  'Para fazer',
  'Em andamento',
  'Concluída',
  'Concluídas',
  'Atrasadas',
  'Nova conversa',
  'Salvar',
  'Duplicar',
] as const;

const InitResult = z.object({
  result: z.object({
    instructions: z.string(),
  }),
});

const ToolsListResult = z.object({
  result: z.object({
    tools: z.array(
      z.object({
        name: z.string(),
        title: z.string().optional(),
        description: z.string(),
        inputSchema: z.unknown(),
        outputSchema: z.unknown(),
      }),
    ),
  }),
});

function findPortugueseScreenNames(text: string): string[] {
  const hits: string[] = [];
  if (PORTUGUESE_ACCENT.test(text)) hits.push('accented Portuguese character');
  for (const name of OLD_SCREEN_NAMES) {
    if (text.includes(name)) hits.push(name);
  }
  return hits;
}

function collectDescriptions(value: unknown, path: string, out: { path: string; text: string }[]): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      collectDescriptions(item, `${path}[${String(index)}]`, out);
    });
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  for (const [key, entry] of Object.entries(value)) {
    const nextPath = `${path}.${key}`;
    if (key === 'description' && typeof entry === 'string') out.push({ path: nextPath, text: entry });
    else collectDescriptions(entry, nextPath, out);
  }
}

describe('[mcp:english-screen-names] MCP instructions, tools, and schemas', () => {
  it('[mcp:english-screen-names] contain no Portuguese accented characters or old screen names', async () => {
    const { app } = createTestMcp();
    const initResponse = await post(app, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '0.0.0' } },
    });
    const initBody = InitResult.parse(await initResponse.json());
    const toolsResponse = await post(app, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const tools = ToolsListResult.parse(await toolsResponse.json()).result.tools;

    const texts: { path: string; text: string }[] = [{ path: 'instructions', text: initBody.result.instructions }];
    for (const tool of tools) {
      texts.push({ path: `tool.${tool.name}.title`, text: tool.title ?? '' });
      texts.push({ path: `tool.${tool.name}.description`, text: tool.description });
      collectDescriptions(tool.inputSchema, `tool.${tool.name}.inputSchema`, texts);
      collectDescriptions(tool.outputSchema, `tool.${tool.name}.outputSchema`, texts);
    }

    expect(texts.length).toBeGreaterThan(tools.length);
    const violations = texts.flatMap(({ path, text }) => {
      const found = findPortugueseScreenNames(text);
      return found.length > 0 ? [`${path}: ${found.join(', ')}`] : [];
    });
    expect(violations).toEqual([]);
  });

  it('[mcp:english-screen-names] rejects old Portuguese screen names and accented characters', () => {
    expect(findPortugueseScreenNames('The person decides in "Aprovações".')).toEqual(['accented Portuguese character', 'Aprovações']);
    expect(findPortugueseScreenNames('Stored in "Arquivadas".')).toEqual(['Arquivadas']);
    expect(findPortugueseScreenNames('Moved to the "Lixeira".')).toEqual(['Lixeira']);
    expect(findPortugueseScreenNames('Never from a "Só local" space.')).toEqual(['accented Portuguese character', 'Só local']);
    expect(findPortugueseScreenNames('Turned off in Configurações › IA.')).toEqual(['accented Portuguese character', 'Configurações']);
    expect(findPortugueseScreenNames('Read: always allowed in "Local only", "Archived", "Trash", and "Approvals".')).toEqual([]);
  });
});
