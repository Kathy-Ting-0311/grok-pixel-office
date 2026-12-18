import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';

const frontendPort = Number(process.env.OFFICE_FRONTEND_PORT ?? 5173);
const apiPort = Number(process.env.OFFICE_PORT ?? 4319);

export default defineConfig(({ mode }) => ({
  ...(mode === 'demo' ? { envDir: false } : {}),
  plugins: [
    react(),
    tailwind(),
    ...(mode === 'demo'
      ? [
          {
            name: 'pixel-office-demo-entry',
            transformIndexHtml: {
              order: 'pre' as const,
              handler: (html: string) =>
                html
                  .replace('/frontend/src/main.tsx', '/frontend/src/demo/main.tsx')
                  .replace(
                    'Pixel Office · Grok Bot Office Simulator',
                    'Pixel Office · Public Demo',
                  ),
            },
          },
        ]
      : []),
  ],
  server: {
    host: '127.0.0.1',
    allowedHosts: ['mausdemo.office-kat.uk'],
    port: frontendPort,
    strictPort: true,
    proxy:
      mode === 'demo'
        ? undefined
        : {
            '/api': { target: `http://127.0.0.1:${apiPort}`, changeOrigin: false },
          },
  },
  cacheDir: '.vite-cache',
  build: { chunkSizeWarningLimit: 2000, outDir: mode === 'demo' ? 'dist-demo' : 'dist' },
}));
