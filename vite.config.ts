import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const projectRoot = path.dirname(fileURLToPath(import.meta.url));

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
        '@': projectRoot,
      },
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id: string) {
            if (id.includes('/components/Sidebar.tsx')) return 'app-sidebar';
            if (!id.includes('node_modules')) return undefined;
            if (id.includes('/react-dom/') || id.includes('/react/')) return 'vendor-react';
            if (id.includes('/firebase/firestore/') || id.includes('/@firebase/firestore/')) {
              return 'vendor-firebase-firestore';
            }
            if (id.includes('/firebase/auth/') || id.includes('/@firebase/auth/')) {
              return 'vendor-firebase-auth';
            }
            if (id.includes('/firebase/') || id.includes('/@firebase/')) return 'vendor-firebase-core';
            if (id.includes('/react-markdown/')) return 'vendor-react-markdown';
            if (id.includes('/remark-') || id.includes('/rehype-')) return 'vendor-markdown-parser';
            if (id.includes('/highlight.js/') || id.includes('/prism-react-renderer/')) {
              return 'vendor-syntax-highlight';
            }
            if (id.includes('/katex/')) return 'vendor-katex';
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
