import { defineConfig } from 'vitest/config';

const databaseTests = [
  'apps/trip-workspace-service/src/dresscode/v11.service.test.ts',
  'apps/trip-workspace-service/src/dresscode/v11-synchronization.test.ts',
  'apps/trip-workspace-service/src/dresscode/v11-notifications.test.ts',
  'apps/trip-workspace-service/src/planning/dress-code-media.service.test.ts',
];
const include = [
  'packages/*/src/**/*.test.ts',
  'apps/*/src/**/*.test.ts',
  'apps/*/tests/**/*.test.ts',
  'scripts/*.test.ts',
];
const exclude = ['**/node_modules/**', '**/dist/**', '.cache/**', '.pnpm-store/**'];

export default defineConfig({
  test: {
    // Database suites start isolated PostgreSQL containers; bound concurrency with CLI fixtures.
    maxWorkers: 2,
    projects: [
      { test: { name: 'unit', include, exclude: [...exclude, ...databaseTests] } },
      { test: { name: 'postgres', include: databaseTests, exclude } },
    ],
  },
});
