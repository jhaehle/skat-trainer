import { defineConfig } from 'vitest/config';

// Relative base so the build works under https://<user>.github.io/skat-trainer/
export default defineConfig({
  base: './',
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
