import { runHealthCheck } from './check.ts';

process.exitCode = await runHealthCheck(process.env, (message) => {
  console.error(message);
});
