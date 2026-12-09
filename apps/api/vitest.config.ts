import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Integration tests share one PostgreSQL test database, so files run one after another.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
  plugins: [
    // swc emits the decorator metadata that NestJS dependency injection needs; esbuild does not.
    swc.vite({ module: { type: 'es6' } }),
  ],
});
