import { runMigrateCommand } from './commands.ts';

await runMigrateCommand(process.env);
console.log('Migrations applied.');
