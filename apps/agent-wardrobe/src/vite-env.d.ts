/// <reference types="vite/client" />

declare const __APP_DATA_MODE__: 'mock' | 'muse' | 'dot';
declare const __APP_RELEASE_VERSION__: string;
declare const __APP_GIT_COMMIT__: string;

interface ImportMetaEnv {
  readonly VITE_DATA_MODE?: 'mock' | 'muse' | 'dot';
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
