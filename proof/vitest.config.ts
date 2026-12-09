import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.proof.test.ts'],
    // Each proof drives hundreds of parallel requests itself; proofs run one after another.
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
