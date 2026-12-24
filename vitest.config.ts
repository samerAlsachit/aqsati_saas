import { defineConfig } from 'vitest/config';

const server = { globalSetup: ['tests/support/global-setup.ts'], testTimeout: 60_000, hookTimeout: 90_000 };

export default defineConfig({
  test: {
    reporters: process.env.GITHUB_ACTIONS ? ['default', 'github-actions'] : ['default'],
    // The development computer has little free memory.
    maxWorkers: process.env.CI ? 4 : 2,
    projects: [
      { extends: true, test: { name: 'unit', include: ['packages/*/test/**/*.test.ts', 'apps/*/test/unit/**/*.test.ts'] } },
      { extends: true, test: { name: 'db', include: ['tests/db/**/*.test.ts'], ...server } },
      { extends: true, test: { name: 'sync', include: ['tests/sync/**/*.test.ts'], ...server } },
      { extends: true, test: { name: 'measure', include: ['tests/measure/**/*.test.ts'], ...server } },
      // Needs `pnpm app:package:dir`. The tests of one file follow each other.
      { extends: true, test: { name: 'electron', include: ['tests/electron/**/*.test.ts'], testTimeout: 90_000, hookTimeout: 60_000 } },
      // Installs the program for the current user, so it runs only on GitHub's computers.
      { extends: true, test: { name: 'installer', include: ['tests/installer/**/*.test.ts'], testTimeout: 180_000, hookTimeout: 60_000 } },
    ],
  },
});
