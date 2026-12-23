const { test } = require("node:test");
const assert = require("node:assert");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const SCRIPT = path.join(__dirname, "..", "create-admin.js");

// Empty temp cwd so dotenv finds no .env; no MONGO_URI so nothing can connect.
const run = (env) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "create-admin-"));
  try {
    return spawnSync(process.execPath, [SCRIPT], {
      cwd,
      env: { PATH: process.env.PATH, ...env },
      encoding: "utf8",
      timeout: 5000,
    });
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
};

const vars = (password) => ({
  SUPER_ADMIN_EMAIL: "a@b.test",
  SUPER_ADMIN_PASSWORD: password,
  SUPER_ADMIN_NAME: "A",
});

const expectFailure = (env, pattern) => {
  const { status, stderr } = run(env);
  assert.match(stderr, pattern);
  assert.strictEqual(status, 1);
};

test("missing SUPER_ADMIN_* vars are named", () =>
  expectFailure({}, /Missing.*SUPER_ADMIN_EMAIL, SUPER_ADMIN_PASSWORD, SUPER_ADMIN_NAME/));

test("a password under 8 characters is rejected", () =>
  expectFailure(vars("1234567"), /SUPER_ADMIN_PASSWORD must be at least 8 characters/));

test("valid vars get as far as needing MONGO_URI", () =>
  expectFailure(vars("12345678"), /Missing.*MONGO_URI/));
