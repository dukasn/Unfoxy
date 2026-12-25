import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const rootDir = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root: rootDir,
  resolve: {
    alias: {
      '@unfoxy/shared': resolve(rootDir, 'packages/shared/src/index.ts'),
      '@unfoxy/extractor': resolve(rootDir, 'packages/extractor/src/index.ts'),
      '@unfoxy/parser': resolve(rootDir, 'packages/parser/src/index.ts'),
      '@unfoxy/muxer': resolve(rootDir, 'packages/muxer/src/index.ts'),
    },
  },
  test: {
    include: ['packages/*/src/**/*.test.ts', 'packages/*/test/**/*.test.ts'],
  },
});
