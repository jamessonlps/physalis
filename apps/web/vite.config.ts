import { resolve } from 'node:path';

import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

import { webProxy } from './vite.proxy.ts';

function proxyPorts(mode: string): { api: string; collab: string } {
  const env = loadEnv(mode, resolve(import.meta.dirname, '../..'), '');
  return {
    api: process.env['API_PORT'] ?? env['API_PORT'] ?? '3001',
    collab: process.env['COLLAB_PORT'] ?? env['COLLAB_PORT'] ?? '3002',
  };
}

export default defineConfig(({ mode }) => {
  const proxy = webProxy(proxyPorts(mode));
  return {
    plugins: [
      tanstackRouter({ target: 'react', autoCodeSplitting: true }),
      react(),
      tailwindcss(),
    ],
    server: { proxy },
    preview: { proxy },
  };
});
