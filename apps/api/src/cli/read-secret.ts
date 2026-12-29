import { createInterface } from 'node:readline';
import { Writable, type Readable } from 'node:stream';

export interface SecretReader {
  ask(prompt: string): Promise<string>;
  close(): void;
}

export function createSecretReader(input: Readable, output: Writable): SecretReader {
  const muted = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
  const readline = createInterface({ input, output: muted, terminal: 'isTTY' in input && input.isTTY === true });
  const lines = readline[Symbol.asyncIterator]();
  return {
    async ask(prompt) {
      output.write(prompt);
      const next = await lines.next();
      output.write('\n');
      return next.done === true ? '' : next.value;
    },
    close: () => {
      readline.close();
    },
  };
}
