import { expect, test } from '@playwright/test';
import { AwsClient } from 'aws4fetch';
import { randomBytes } from 'node:crypto';

function required(name: string): string {
  const value = process.env[name];
  expect(value, `run.ts passes ${name} to Playwright`).toBeDefined();
  return value ?? '';
}

test('[e2e:s3-in-environment] with the app’s credentials, PUT, GET and DELETE on the bucket; with no credential and with a wrong credential, 403', async () => {
  const endpoint = required('E2E_S3_ENDPOINT');
  const bucket = required('E2E_S3_BUCKET');
  const accessKeyId = required('E2E_S3_ACCESS_KEY_ID');
  const secretAccessKey = required('E2E_S3_SECRET_ACCESS_KEY');
  expect(bucket).toBe('physalis-attachments');

  const url = `${endpoint}/${bucket}/e2e-${randomBytes(6).toString('hex')}.txt`;
  const content = `content ${randomBytes(6).toString('hex')}`;
  const app = new AwsClient({ accessKeyId, secretAccessKey, service: 's3', region: 'us-east-1', retries: 0 });
  const wrong = new AwsClient({ accessKeyId, secretAccessKey: randomBytes(20).toString('hex'), service: 's3', region: 'us-east-1', retries: 0 });
  const status = async (client: AwsClient | undefined, method: string, body?: string): Promise<{ status: number; text: string }> => {
    const init = body === undefined ? { method } : { method, body };
    const response = client === undefined ? await fetch(url, init) : await client.fetch(url, init);
    return { status: response.status, text: await response.text() };
  };

  await expect
    .poll(
      async () => {
        const put = await status(app, 'PUT', content);
        return put.status === 200 ? 200 : `${String(put.status)} ${put.text.slice(0, 300)}`;
      },
      { timeout: 30_000, message: "S3 to accept the app's write" },
    )
    .toBe(200);
  const read = await status(app, 'GET');
  expect(read).toEqual({ status: 200, text: content });

  for (const client of [undefined, wrong]) {
    expect((await status(client, 'GET')).status).toBe(403);
    expect((await status(client, 'PUT', 'intruder')).status).toBe(403);
    expect((await status(client, 'DELETE')).status).toBe(403);
  }
  expect(await status(app, 'GET')).toEqual({ status: 200, text: content });

  expect((await status(app, 'DELETE')).status).toBe(204);
  expect((await status(app, 'GET')).status).toBe(404);
});
