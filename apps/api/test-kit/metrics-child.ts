import { startTelemetry } from '@physalis/telemetry';
import { listen } from '../src/platform/server.ts';
import { BEARER, createTestApp, DOWNLOAD_TICKET, TASK, WORKSPACE_ID } from './fake-core.ts';

const endpoint = process.env['CHILD_OTLP_ENDPOINT'];
if (endpoint === undefined) throw new Error('CHILD_OTLP_ENDPOINT is missing');
const telemetry = startTelemetry({ serviceName: 'physalis-api-test', environment: 'test', otlpEndpoint: endpoint, enabled: true });
const { app } = createTestApp({ core: { getTask: () => Promise.resolve(TASK), agentDownloadByTicket: () => Promise.resolve(null) } });
const server = await listen(app, { port: 0 });
const base = `http://127.0.0.1:${String(server.port)}`;
const paths = [`/health/live`, `/workspaces/${WORKSPACE_ID}/tasks/${TASK.id}?q=secret-in-query`, `/not/exists/${WORKSPACE_ID}`, `/mcp/downloads/${DOWNLOAD_TICKET}`];
for (const path of paths) await (await fetch(`${base}${path}`, { headers: BEARER })).arrayBuffer();
await server.close();
await telemetry.shutdown();
