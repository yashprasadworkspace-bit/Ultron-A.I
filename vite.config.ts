import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';

function resolveAllowedHosts(): string[] {
  const hosts = new Set<string>([
    'localhost',
    '127.0.0.1',
    '.run.app',
    '.aistudio.google.com',
    '.googleusercontent.com',
  ]);

  const extra = (process.env.ALLOWED_HOSTS || '')
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean);
  for (const host of extra) {
    hosts.add(host);
  }

  if (process.env.APP_URL) {
    try {
      const parsed = new URL(process.env.APP_URL);
      if (parsed.hostname) hosts.add(parsed.hostname);
    } catch {
      // Ignore invalid APP_URL placeholder
    }
  }

  return Array.from(hosts);
}

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id: string) {
            if (!id.includes('node_modules')) return undefined;
            if (id.includes('/react-dom/') || id.includes('/react/')) return 'vendor-react';
            if (id.includes('/firebase/') || id.includes('/@firebase/')) return 'vendor-firebase';
            if (
              id.includes('/react-markdown/') ||
              id.includes('/remark-') ||
              id.includes('/rehype-') ||
              id.includes('/katex/') ||
              id.includes('/highlight.js/') ||
              id.includes('/prism-react-renderer/')
            ) {
              return 'vendor-markdown';
            }
            if (id.includes('/motion/') || id.includes('/framer-motion/')) return 'vendor-motion';
            if (id.includes('/lucide-react/')) return 'vendor-icons';
            if (id.includes('/jspdf/')) return 'vendor-pdf';
            return undefined;
          },
        },
      },
    },
    server: {
      allowedHosts: resolveAllowedHosts(),
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
