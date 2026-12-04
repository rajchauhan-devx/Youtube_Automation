import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

function configuredPort(relative: string) {
  const file = new URL(relative, import.meta.url);
  return existsSync(file) ? parseEnv(readFileSync(file, 'utf8')).PORT : undefined;
}

const port = process.env.PORT || configuredPort('./server/.env') || configuredPort('./.env') || '3001';

export default defineConfig({
  plugins: [react()],
  optimizeDeps: {
    include: ['lucide-react'],
  },
  server: {
    watch: {
      // Generated media, model installations and test artifacts are not source.
      // OneDrive can lock these large files while they are being written.
      ignored: ['**/artifacts/**', '**/server/data/**', '**/ComfyUI/**', '**/.backups/**'],
    },
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${port}`,
        changeOrigin: false,
      },
    },
  },
});
