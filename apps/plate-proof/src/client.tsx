import { YjsPlugin } from '@platejs/yjs/react';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Plate, PlateContent, usePlateEditor, type PlateElementProps } from 'platejs/react';
import { DOCUMENT_NAME, schemaPlugins } from './schema.ts';

function Element({ attributes, children, element }: PlateElementProps) {
  switch (element.type) {
    case 'h1': return <h1 {...attributes}>{children}</h1>;
    case 'h2': return <h2 {...attributes}>{children}</h2>;
    case 'h3': return <h3 {...attributes}>{children}</h3>;
    case 'h4': return <h4 {...attributes}>{children}</h4>;
    case 'h5': return <h5 {...attributes}>{children}</h5>;
    case 'h6': return <h6 {...attributes}>{children}</h6>;
    case 'ul': return <ul {...attributes}>{children}</ul>;
    case 'ol': return <ol {...attributes}>{children}</ol>;
    case 'li': return <li {...attributes}>{children}</li>;
    case 'lic': return <span {...attributes}>{children}</span>;
    case 'mention': {
      const ref = element['value'];
      if (typeof ref !== 'string') throw new Error('Mention without a ref.');
      return <span {...attributes} contentEditable={false} data-mention-ref={ref}>{children}{ref}</span>;
    }
    default: return <p {...attributes}>{children}</p>;
  }
}

function Client() {
  const [status, setStatus] = useState('Connecting…');
  const editor = usePlateEditor({
    plugins: [...schemaPlugins, YjsPlugin.configure({ options: {
      cursors: null,
      providers: [{ type: 'hocuspocus', options: {
        name: DOCUMENT_NAME,
        url: `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/collaboration`,
      } }],
      onDisconnect: () => { setStatus('Disconnected'); },
      onError: ({ error }) => { setStatus(`Error: ${error.message}`); },
    } })],
    override: { components: Object.fromEntries(
      ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'lic', 'mention'].map((key) => [key, Element]),
    ) },
    skipInitialization: true,
  });
  useEffect(() => {
    let disposed = false;
    void editor.getApi(YjsPlugin).yjs.init({ value: null }).then(() => {
      if (!disposed && editor.getOption(YjsPlugin, '_isSynced')) setStatus('Synced');
    }).catch((error: unknown) => {
      if (!disposed) setStatus(`Error: ${String(error)}`);
    });
    return () => { disposed = true; editor.getApi(YjsPlugin).yjs.destroy(); };
  }, [editor]);
  return <main>
    <p role="status">{status}</p>
    <Plate editor={editor}><PlateContent aria-label="Proof document" /></Plate>
  </main>;
}

const root = document.getElementById('root');
if (!root) throw new Error('Page root missing.');
createRoot(root).render(<Client />);
