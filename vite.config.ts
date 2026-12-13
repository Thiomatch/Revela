import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      input: {
        app: fileURLToPath(new URL('./index.html', import.meta.url)),
        tvLive: fileURLToPath(new URL('./tv-live.html', import.meta.url)),
      },
    },
  },
  server: {
    port: 5173,
    strictPort: false, // Automatically uses the next available port if 5173 is occupied
  },
});