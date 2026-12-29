import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createSecretReader } from './read-secret.ts';

function capture(): { output: PassThrough; text: () => string } {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on('data', (chunk: Buffer) => chunks.push(chunk));
  return { output, text: () => Buffer.concat(chunks).toString('utf8') };
}

describe('secret reading without echo', () => {
  it('reads one line per question, shows only the prompt and does not echo what was typed, even with several lines at once', async () => {
    const input = new PassThrough();
    const { output, text } = capture();
    const reader = createSecretReader(input, output);
    input.write('first-password\nsecond-password\n');

    const first = await reader.ask('Password: ');
    const second = await reader.ask('Repeat: ');
    reader.close();

    expect([first, second]).toEqual(['first-password', 'second-password']);
    expect(text()).toBe('Password: \nRepeat: \n');
  });

  it('on a terminal (TTY) readline also stays silent: the typed password does not go to the output', async () => {
    const input = Object.assign(new PassThrough(), { isTTY: true });
    const { output, text } = capture();
    const reader = createSecretReader(input, output);
    const answer = reader.ask('Password: ');
    input.write('terminal-password\r');

    expect(await answer).toBe('terminal-password');
    reader.close();
    expect(text()).not.toContain('terminal-password');
    expect(text()).toContain('Password: ');
  });

  it('with the input closed, it returns empty text', async () => {
    const input = new PassThrough();
    const { output } = capture();
    const reader = createSecretReader(input, output);
    input.end();

    expect(await reader.ask('Password: ')).toBe('');
    reader.close();
  });
});
