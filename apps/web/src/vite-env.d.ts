/// <reference types="vite/client" />

// Nilai build-time dari define() di vite.config.ts
declare const __SITA_PAYLOAD_ENCRYPTION__: boolean;
declare const __SITA_PAYLOAD_PUBLIC_KEY__: string;

interface ImportMetaEnv {
  readonly VITE_PAYLOAD_ENCRYPTION?: string;
  readonly VITE_PAYLOAD_PUBLIC_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
