import { createConnection, readDatabaseUrl } from '@physalis/db';
import { seedSynthetic } from './seed-synthetic.ts';

const connection = createConnection(readDatabaseUrl(process.env));
try {
  const userPassword = process.env['SEED_USER_PASSWORD'];
  await seedSynthetic(connection, userPassword === undefined || userPassword === '' ? {} : { userPassword });
  console.log('Synthetic seed written.');
} finally {
  await connection.close();
}
