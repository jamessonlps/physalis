import { Server } from '@hocuspocus/server';
import { appendValue, projectMarkdown, readValue } from './document.ts';
import { agentParagraph, DOCUMENT_NAME, initialValue } from './schema.ts';

export async function startCollaboration() {
  const server = new Server({
    address: '127.0.0.1',
    port: 0,
    quiet: true,
    stopOnSignals: false,
    onLoadDocument({ document }) {
      appendValue(document, initialValue());
      return Promise.resolve();
    },
  });
  await server.listen();
  try {
    const connection = await server.hocuspocus.openDirectConnection(DOCUMENT_NAME, { actor: 'proof-agent' });
    const doc = connection.document;
    if (!doc) throw new Error('Hocuspocus did not open the document.');
    return {
      websocketUrl: server.webSocketURL,
      read: () => readValue(doc),
      markdown: () => projectMarkdown(doc),
      async append(text: string, ref: string) {
        const value = agentParagraph(text, ref);
        await connection.transact((document) => { appendValue(document, value); });
      },
      async close() {
        try { await connection.disconnect(); }
        finally { await server.destroy(); }
      },
    };
  } catch (error) {
    await server.destroy();
    throw error;
  }
}
