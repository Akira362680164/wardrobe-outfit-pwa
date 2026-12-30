import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const releaseMeta = JSON.parse(readFileSync(new URL('../../release-version.json', import.meta.url), 'utf8')) as { releaseVersion: string };
let gitShortSha = 'dev';
try {
  gitShortSha = execSync('git rev-parse --short=7 HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || 'dev';
} catch {
  gitShortSha = 'dev';
}

export default defineConfig(({ mode }) => {
  const dataMode = mode === 'muse' || mode === 'dot' ? mode : 'mock';
  return {
    base: './',
    plugins: [react()],
    define: {
      __APP_DATA_MODE__: JSON.stringify(dataMode),
      __APP_RELEASE_VERSION__: JSON.stringify(process.env.WARDORA_RELEASE_VERSION || releaseMeta.releaseVersion),
      __APP_GIT_COMMIT__: JSON.stringify(process.env.WARDORA_GIT_COMMIT || gitShortSha),
    },
    css: {
      postcss: {},
    },
    worker: {
      format: 'iife',
    },
    build: {
      outDir: `dist/${dataMode}`,
      emptyOutDir: true,
      sourcemap: false,
    },
  };
});
