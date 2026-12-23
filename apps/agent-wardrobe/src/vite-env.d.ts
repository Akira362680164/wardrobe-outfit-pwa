/// <reference types="vite/client" />

declare const __APP_DATA_MODE__: 'mock' | 'muse' | 'dot';

interface ImportMetaEnv {
  readonly VITE_DATA_MODE?: 'mock' | 'muse' | 'dot';
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
