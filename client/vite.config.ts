import { defineConfig } from 'vite';
import path from 'path';

const backendUrl = process.env.VITE_SERVER_URL || 'http://localhost:4000';

export default defineConfig({
  server: {
    port: 3000,
    proxy: {
      '/api': backendUrl,
      '/socket.io': {
        target: backendUrl,
        ws: true,
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
});
