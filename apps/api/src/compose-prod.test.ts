import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AI_ENV_NAMES } from '@physalis/ai';
import { describe, expect, it } from 'vitest';

const COMPOSE_PATH = 'infra/prod/compose.yml';

const DESTINATION_NAME = /(_API_KEY|_BASE_URL|_MODEL)$/;

function composeEnvironment(compose: string, service: string): Map<string, string> {
  const block = new RegExp(`^  ${service}:\\n((?:    .*\\n|\\n)+)`, 'm').exec(compose)?.[1];
  if (block === undefined) throw new Error(`service ${service} is not in the compose file`);
  const lines = block.split('\n');
  const start = lines.indexOf('    environment:');
  if (start === -1) throw new Error(`service ${service} has no environment map`);
  const entries = new Map<string, string>();
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '' || line.trim().startsWith('#')) continue;
    if (!line.startsWith('      ')) break;
    if (line.trim().startsWith('-')) throw new Error(`service ${service}: an environment in list form is not read`);
    const match = /^ {6}([A-Za-z_][A-Za-z0-9_]*): ?(.*)$/.exec(line);
    if (match === null) throw new Error(`service ${service}: unreadable line in environment`);
    entries.set(match[1] ?? '', (match[2] ?? '').trim().replace(/^"(.*)"$/, '$1'));
  }
  return entries;
}

function aiEnvProblems(compose: string, service: string, names: readonly string[]): string[] {
  const environment = composeEnvironment(compose, service);
  const problems: string[] = [];
  for (const name of names) {
    const value = environment.get(name);
    if (value === undefined) {
      problems.push(`${service}: ${name} missing`);
    } else if (!new RegExp(`^\\$\\{${name}(:-[^}$]*)?\\}$`).test(value)) {
      problems.push(`${service}: ${name} does not interpolate its own name`);
    } else if (DESTINATION_NAME.test(name) && value !== `\${${name}:-}`) {
      problems.push(`${service}: ${name} should have an empty default`);
    }
  }
  return problems;
}

const COMPOSE = readFileSync(join(import.meta.dirname, '../../..', COMPOSE_PATH), 'utf8');

describe('daily-use compose: AI environment', () => {
  it('[api:compose-prod-ai-variables] api and worker each receive every variable that packages/ai reads, interpolating its own name, and the targets with an empty default', () => {
    expect(AI_ENV_NAMES.length).toBeGreaterThan(15);
    for (const service of ['api', 'worker']) {
      expect(aiEnvProblems(COMPOSE, service, AI_ENV_NAMES), service).toEqual([]);
    }
  });

  it('[api:compose-prod-ai-variables] the gateway addresses and the embedding models reach the api and the worker', () => {
    for (const service of ['api', 'worker']) {
      const environment = composeEnvironment(COMPOSE, service);
      for (const name of ['ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL', 'AI_EMBEDDING_MODEL', 'AI_EMBEDDING_LOCAL_MODEL', 'AI_APP_MODEL', 'AI_APP_LOCAL_MODEL', 'AI_MAX_STEPS']) {
        expect(environment.get(name), `${service}: ${name}`).toMatch(new RegExp(`^\\$\\{${name}:-.*\\}$`));
      }
    }
  });

  it('[api:compose-prod-secrets-key] the api and the worker (the GitHub token) receive SECRETS_KEY as ${SECRETS_KEY:-} (optional), and no other service receives it', () => {
    expect(composeEnvironment(COMPOSE, 'api').get('SECRETS_KEY')).toBe('${SECRETS_KEY:-}');
    expect(composeEnvironment(COMPOSE, 'worker').get('SECRETS_KEY')).toBe('${SECRETS_KEY:-}');
    const services = [...COMPOSE.matchAll(/^ {2}([a-z][a-z-]*):$/gm)].map((match) => match[1] ?? '');
    expect(services).toEqual(expect.arrayContaining(['api', 'web', 'worker', 'collab', 'migrate', 'backup', 'postgres', 'seaweedfs']));
    for (const service of services.filter((name) => name !== 'api' && name !== 'worker')) {
      const block = new RegExp(`^  ${service}:\\n((?:    .*\\n|\\n)+)`, 'm').exec(COMPOSE)?.[1] ?? '';
      expect(block.length, service).toBeGreaterThan(0);
      expect(block, service).not.toContain('SECRETS_KEY');
    }
  });

  it('[api:compose-prod-detects-missing] the helper refuses a missing name, a literal value, a non-empty default and the list form', () => {
    const synthetic = [
      'services:',
      '  api:',
      '    environment:',
      '      # comment',
      '      AI_PROVIDER: ${AI_PROVIDER:-auto}',
      '      OPENAI_API_KEY: literal-value',
      '      ANTHROPIC_API_KEY: ${ANTHROPIC_API_KEY:-abc}',
      '      AI_MAX_STEPS: "${AI_MAX_STEPS}"',
      '  worker:',
      '    environment:',
      '      - AI_PROVIDER=${AI_PROVIDER:-}',
      '  collab:',
      '    image: x',
      '',
    ].join('\n');
    const names = ['AI_PROVIDER', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'AI_MAX_STEPS', 'AI_APP_MODEL'];
    expect(aiEnvProblems(synthetic, 'api', names)).toEqual([
      'api: OPENAI_API_KEY does not interpolate its own name',
      'api: ANTHROPIC_API_KEY should have an empty default',
      'api: AI_APP_MODEL missing',
    ]);
    expect(() => aiEnvProblems(synthetic, 'worker', names)).toThrow('list form');
    expect(() => aiEnvProblems(synthetic, 'collab', names)).toThrow('has no environment map');
    expect(() => aiEnvProblems(synthetic, 'web', names)).toThrow('is not in the compose file');
  });
});
