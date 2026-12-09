import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 8180,
    // Same shape as the nginx proxy in production: /api/x on the web origin is /x on the api.
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:4200',
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
});
