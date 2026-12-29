import type { ProxyOptions } from 'vite';

export function webProxy(ports: { readonly api: string; readonly collab: string }): Record<string, ProxyOptions> {
  return {
    '/api': {
      target: `http://127.0.0.1:${ports.api}`,
      changeOrigin: false,
      rewrite: (path) => path.replace(/^\/api(?=\/|$)/, '') || '/',
    },
    '/mcp': {
      target: `http://127.0.0.1:${ports.api}`,
      changeOrigin: false,
    },
    '/oauth/': {
      target: `http://127.0.0.1:${ports.api}`,
      changeOrigin: false,
    },
    '/.well-known/oauth-': {
      target: `http://127.0.0.1:${ports.api}`,
      changeOrigin: false,
    },
    '/collab': {
      target: `http://127.0.0.1:${ports.collab}`,
      changeOrigin: false,
      ws: true,
    },
  };
}
