import { ErrorResponse, type ConnectionScope, type ExecutionContext, type McpToolName } from '@physalis/contracts';
import { parseOrFail, type Core } from '@physalis/core';
import { createHash } from 'node:crypto';
import { z } from 'zod';

export interface ToolContext {
  readonly core: Core;
  readonly ctx: ExecutionContext & { readonly tokenId: string; readonly traceId: string };
  readonly now: Date;
  readonly responseTokenLimit: number;
  readonly origin: string;
}

export function needsScope(scope: ConnectionScope): string {
  return `Write: requires the ${scope} permission of your connection (see get_session); the target must be inside its places. `;
}

export interface ToolSpec<Input extends z.ZodType, Output extends z.ZodType> {
  readonly name: McpToolName;
  readonly title: string;
  readonly description: string;
  readonly readOnly: boolean;
  readonly input: Input;
  readonly output: Output;
  run(tool: ToolContext, args: z.output<Input>): Promise<z.input<Output>>;
}

export interface Tool {
  readonly name: McpToolName;
  readonly title: string;
  readonly description: string;
  readonly descriptionSha256: string;
  readonly readOnly: boolean;
  readonly inputSchema: Record<string, unknown>;
  readonly outputSchema: Record<string, unknown>;
  invoke(tool: ToolContext, args: unknown): Promise<Record<string, unknown>>;
}

function announcedOutput(output: z.ZodType): z.ZodType {
  const variants = output instanceof z.ZodUnion ? output.options : [output];
  return z.union([...variants, ErrorResponse]);
}

export function defineTool<Input extends z.ZodType, Output extends z.ZodType>(spec: ToolSpec<Input, Output>): Tool {
  return {
    name: spec.name,
    title: spec.title,
    description: spec.description,
    descriptionSha256: createHash('sha256').update(spec.description, 'utf8').digest('hex'),
    readOnly: spec.readOnly,
    inputSchema: z.toJSONSchema(spec.input, { io: 'input' }),
    outputSchema: z.toJSONSchema(announcedOutput(spec.output), { io: 'output' }),
    async invoke(tool, args) {
      const parsed = parseOrFail(spec.input, args ?? {}, ['arguments']);
      const output = await spec.run(tool, parsed);
      return z.record(z.string(), z.unknown()).parse(spec.output.parse(output));
    },
  };
}
