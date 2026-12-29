import { runInstallQueueCommand } from '../install.ts';

await runInstallQueueCommand(process.env);
console.log('Queue schema installed.');
