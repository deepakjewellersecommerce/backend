/**
 * Vitest configuration for the backend (CommonJS, Node environment).
 *
 * Tests boot their own Express app and connect to a throwaway
 * mongodb-memory-server instance, so no live database is touched.
 *
 * `test/dashboard-analytics.test.js` is excluded: it imports `../index`,
 * which connects to the MONGO_URI from `.env` (a live Atlas cluster) and
 * schedules cron jobs. It predates this harness and has no memory-server
 * setup of its own.
 */
module.exports = {
  test: {
    environment: "node",
    // describe/it/expect/beforeAll are available without imports (CJS tests).
    globals: true,
    include: ["test/**/*.test.js"],
    exclude: [
      "test/dashboard-analytics.test.js",
      "**/node_modules/**",
      "**/dist/**",
      "**/build/**",
    ],
    // mongodb-memory-server may need to start mongod and create indexes.
    testTimeout: 120000,
    hookTimeout: 120000,
    // One mongod instance per test file keeps state isolated.
    fileParallelism: false,
    env: {
      NODE_ENV: "test",
      // Production runs in UTC; an IST laptop would hide server-timezone bugs.
      TZ: "UTC",
      JWT_SECRET_ADMIN: "phase0-test-admin-secret",
      JWT_SECRET_USER: "phase0-test-user-secret",
    },
  },
};
