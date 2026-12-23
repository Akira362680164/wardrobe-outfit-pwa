import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const dataMode = mode === 'muse' || mode === 'dot' ? mode : 'mock';
  return {
    base: './',
    plugins: [react()],
    define: {
      __APP_DATA_MODE__: JSON.stringify(dataMode),
    },
    css: {
      postcss: {},
    },
    build: {
      outDir: `dist/${dataMode}`,
      emptyOutDir: true,
      sourcemap: false,
    },
  };
});
