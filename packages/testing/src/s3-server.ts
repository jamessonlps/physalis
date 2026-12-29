import { randomBytes } from 'node:crypto';
import { AwsClient } from 'aws4fetch';
import { GenericContainer, Wait } from 'testcontainers';
import { waitFor } from './wait-for.ts';

export const S3_SERVER_IMAGE = 'chrislusf/seaweedfs:4.52';
const S3_PORT = 8333;
const REGION = 'us-east-1';

export interface TestS3Credentials {
  accessKeyId: string;
  secretAccessKey: string;
}

export interface RunningTestS3 {
  endpoint: string;
  region: string;
  bucket: string;
  app: TestS3Credentials;
  readOnly: TestS3Credentials;
  stop: () => Promise<void>;
}

function credentials(): TestS3Credentials {
  return { accessKeyId: `AK${randomBytes(9).toString('hex').toUpperCase()}`, secretAccessKey: randomBytes(24).toString('base64url') };
}

export async function startTestS3(): Promise<RunningTestS3> {
  const admin = credentials();
  const app = credentials();
  const readOnly = credentials();
  const identity = (name: string, keys: TestS3Credentials, actions: string[]) => ({
    name,
    credentials: [{ accessKey: keys.accessKeyId, secretKey: keys.secretAccessKey }],
    actions,
  });
  const config = {
    identities: [
      identity('admin', admin, ['Admin', 'Read', 'List', 'Tagging', 'Write']),
      identity('app', app, ['Read', 'List', 'Write']),
      identity('reader', readOnly, ['Read', 'List']),
    ],
  };
  const container = await new GenericContainer(S3_SERVER_IMAGE)
    .withCopyContentToContainer([{ content: JSON.stringify(config), target: '/etc/seaweedfs/s3.json' }])
    .withCommand(['server', '-s3', '-s3.config=/etc/seaweedfs/s3.json', '-dir=/data', '-ip.bind=0.0.0.0', '-volume.max=5'])
    .withExposedPorts(S3_PORT)
    .withWaitStrategy(Wait.forHttp('/healthz', S3_PORT))
    .withStartupTimeout(120_000)
    .start();
  const endpoint = `http://${container.getHost()}:${String(container.getMappedPort(S3_PORT))}`;
  const bucket = `physalis-${randomBytes(4).toString('hex')}`;
  const client = new AwsClient({ ...admin, service: 's3', region: REGION, retries: 0 });
  const status = async (url: string, method: string, body?: string): Promise<number> => {
    const response = await client.fetch(url, body === undefined ? { method } : { method, body });
    await response.arrayBuffer();
    return response.status;
  };
  try {
    await waitFor(
      async () => {
        const created = await status(`${endpoint}/${bucket}`, 'PUT');
        return (created === 200 || created === 409) && (await status(`${endpoint}/${bucket}/done`, 'PUT', 'ok')) === 200;
      },
      { timeoutMs: 60_000, intervalMs: 500, description: 'SeaweedFS to accept writes' },
    );
    await status(`${endpoint}/${bucket}/done`, 'DELETE');
  } catch (error) {
    await container.stop();
    throw error;
  }
  return {
    endpoint,
    region: REGION,
    bucket,
    app,
    readOnly,
    stop: async () => {
      await container.stop();
    },
  };
}
