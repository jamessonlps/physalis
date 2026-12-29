import { startFakeOidc } from './oidc/index.ts';

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`missing variable ${name}`);
  return value;
}

const provider = await startFakeOidc({
  port: Number(required('OIDC_FAKE_PORT')),
  clientId: required('OIDC_FAKE_CLIENT_ID'),
  clientSecret: required('OIDC_FAKE_CLIENT_SECRET'),
  redirectUri: required('OIDC_FAKE_REDIRECT_URI'),
});
console.log(`Fake OIDC provider at ${provider.issuer}.`);

const stop = (): void => {
  provider.close().then(
    () => process.exit(0),
    () => process.exit(1),
  );
};
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
