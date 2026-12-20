import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In development, /api requests are forwarded to the NestJS backend.
export default defineConfig({
  plugins: [react()],
  server: {
    host: true, // reachable from phones on the same WiFi (useful in the demo)
    proxy: { '/api': process.env.BACKEND_URL ?? 'http://127.0.0.1:3000' },
  },
  preview: { proxy: { '/api': process.env.BACKEND_URL ?? 'http://127.0.0.1:3000' } },
});
