import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import {
  buildWeb,
  createConfig,
  createDisposableAccount,
  describeError,
  E2eError,
  migrateAndSeed,
  removeWorkerDir,
  SEED_EMAIL,
  setDisposableAccountLocale,
  startApi,
  startCollab,
  startFakeGithub,
  startFakeOidc,
  startInfra,
  startPreview,
  startWorker,
  teardownInfra,
  WEB_DIR,
  type E2eConfig,
} from './environment.ts';

type Cleanup = () => Promise<void>;

function runPlaywright(config: E2eConfig, args: readonly string[]): Promise<number> {
  return new Promise((done, fail) => {
    const child = spawn(
      process.execPath,
      [resolve(WEB_DIR, 'node_modules/@playwright/test/cli.js'), 'test', '--config', 'e2e/playwright.config.ts', ...args],
      {
        cwd: WEB_DIR,
        env: {
          ...process.env,
          E2E_BASE_URL: config.webOrigin,
          E2E_API_URL: config.apiUrl,
          E2E_DATABASE_URL: config.databaseUrl,
          E2E_EMAIL: SEED_EMAIL,
          E2E_PASSWORD: config.seedPassword,
          E2E_ACCOUNT_EMAIL: config.account.email,
          E2E_ACCOUNT_PASSWORD: config.account.password,
          E2E_WORKER_HEARTBEAT_FILE: config.workerHeartbeatFile,
          E2E_S3_ENDPOINT: config.s3.endpoint,
          E2E_S3_BUCKET: config.s3.bucket,
          E2E_S3_ACCESS_KEY_ID: config.s3.accessKeyId,
          E2E_S3_SECRET_ACCESS_KEY: config.s3.secretAccessKey,
          E2E_OIDC_URL: config.oidc.url,
          E2E_GITHUB_URL: config.githubUrl,
        },
        stdio: 'inherit',
      },
    );
    child.once('error', fail);
    child.once('exit', (code) => {
      done(code ?? 1);
    });
  });
}

async function main(): Promise<void> {
  const cleanups: Cleanup[] = [];
  let cleaning: Promise<void> | undefined;

  const runCleanups = (): Promise<void> => {
    cleaning ??= (async () => {
      for (const cleanup of cleanups.splice(0).reverse()) {
        try {
          await cleanup();
        } catch (error) {
          console.error(`[e2e] cleanup failed: ${describeError(error)}`);
          process.exitCode = 1;
        }
      }
    })();
    return cleaning;
  };

  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]] as const) {
    process.once(signal, () => {
      console.error(`[e2e] ${signal} received: cleaning up the environment`);
      void runCleanups().finally(() => {
        process.exit(code);
      });
    });
  }

  try {
    const config = await createConfig();
    cleanups.push(() => removeWorkerDir(config));
    cleanups.push(() => teardownInfra(config));
    await startInfra(config);
    await migrateAndSeed(config);
    await createDisposableAccount(config);

    const oidc = await startFakeOidc(config);
    cleanups.push(() => oidc.stopClean());

    const github = await startFakeGithub(config);
    cleanups.push(() => github.stopClean());

    const api = startApi(config);
    cleanups.push(() => api.stop());
    await api.waitHealthy(`${config.apiUrl}/health`);
    await setDisposableAccountLocale(config);

    const worker = await startWorker(config);
    cleanups.push(() => worker.stopClean());

    const collab = await startCollab(config);
    cleanups.push(() => collab.stopClean());

    await buildWeb();
    const preview = startPreview(config);
    cleanups.push(() => preview.stop());
    await preview.waitHealthy(`${config.webOrigin}/api/health`);

    const code = await runPlaywright(config, process.argv.slice(2));
    if (code !== 0) process.exitCode = code;
  } catch (error) {
    console.error(`[e2e] FAILED: ${error instanceof E2eError ? error.message : describeError(error)}`);
    process.exitCode = 1;
  } finally {
    await runCleanups();
  }
}

await main();
