import { startFakeGithub } from './github/index.ts';

const port = Number(process.env['FAKE_GITHUB_PORT']);
if (!Number.isInteger(port) || port <= 0) throw new Error('missing variable FAKE_GITHUB_PORT');

const github = await startFakeGithub({ port });
console.log(`Fake GitHub at ${github.url}.`);

const stop = (): void => {
  github.close().then(
    () => process.exit(0),
    () => process.exit(1),
  );
};
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
