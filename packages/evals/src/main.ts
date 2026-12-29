import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFakeEmbeddingPort, startThrowawayDatabase } from '@physalis/testing/throwaway';
import { runCli } from './cli.ts';
import { parseCorpus } from './corpus.ts';
import { runRetrieval } from './run/runner.ts';

const root = join(import.meta.dirname, '..');
const baselinePath = join(root, 'baseline.json');

process.exitCode = await runCli({
  args: process.argv.slice(2),
  execute: async () => {
    const corpus = parseCorpus(JSON.parse(readFileSync(join(root, 'corpus', 'golden-set.json'), 'utf8')));
    const database = await startThrowawayDatabase();
    try {
      return await runRetrieval({ db: database.db, corpus, port: createFakeEmbeddingPort({ local: null }) });
    } finally {
      await database.dispose();
    }
  },
  readBaseline: (): unknown => JSON.parse(readFileSync(baselinePath, 'utf8')),
  writeBaseline: (baseline) => {
    writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`);
  },
  print: (text) => {
    process.stdout.write(`${text}\n`);
  },
});
