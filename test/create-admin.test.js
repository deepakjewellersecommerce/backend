/**
 * create-admin.js env checks, run as a child process. Nothing can connect:
 * mongoose.connect is stubbed and the temp cwd holds no .env (live database).
 */

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const SCRIPT = path.join(__dirname, "..", "create-admin.js");

const run = (env) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "create-admin-"));
  try {
    const stub = path.join(cwd, "stub.js");
    fs.writeFileSync(
      stub,
      `require(${JSON.stringify(require.resolve("mongoose"))}).connect = async () => {};`
    );
    return spawnSync(process.execPath, ["-r", stub, SCRIPT], {
      cwd,
      env: { PATH: process.env.PATH, ...env },
      encoding: "utf8",
      timeout: 30000,
    });
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
};

const expectFailure = (env, pattern) => {
  const { status, stderr } = run(env);
  expect(stderr).toMatch(pattern);
  expect(status).toBe(1);
};

describe("create-admin.js", () => {
  // The script checks MONGO_URI before the other vars, so it has to be set here.
  it("names the missing SUPER_ADMIN_* vars", () =>
    expectFailure(
      { MONGO_URI: "mongodb://stub.invalid/x" },
      /Missing.*SUPER_ADMIN_EMAIL, SUPER_ADMIN_PASSWORD, SUPER_ADMIN_NAME/
    ));

  it("fails without MONGO_URI", () =>
    expectFailure(
      { SUPER_ADMIN_EMAIL: "a@b.test", SUPER_ADMIN_PASSWORD: "12345678", SUPER_ADMIN_NAME: "A" },
      /Missing.*MONGO_URI/
    ));
});
