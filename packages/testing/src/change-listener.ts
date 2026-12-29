import { Client } from 'pg';
import { waitFor } from './wait-for.ts';

export interface NotifyListener {
  readonly payloads: readonly string[];
  waitForCount(count: number, timeoutMs?: number): Promise<void>;
  clear(): void;
  close(): Promise<void>;
}

export async function openNotifyListener(connectionString: string, channel: string): Promise<NotifyListener> {
  const client = new Client({ connectionString });
  const payloads: string[] = [];
  client.on('notification', (message) => {
    if (message.channel === channel && message.payload !== undefined) payloads.push(message.payload);
  });
  await client.connect();
  await client.query(`LISTEN "${channel}"`);
  let closed = false;
  return {
    payloads,
    waitForCount: (count, timeoutMs = 5000) =>
      waitFor(() => payloads.length >= count, {
        timeoutMs,
        description: `${String(count)} notice(s) on channel ${channel}`,
      }),
    clear: () => {
      payloads.length = 0;
    },
    close: async () => {
      if (closed) return;
      closed = true;
      await client.end();
    },
  };
}
