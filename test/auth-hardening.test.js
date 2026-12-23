const { test, beforeEach } = require("node:test");
const assert = require("node:assert");

// Stubs go in before any app require: no .env, no network, no database.
require("dotenv").config = () => ({});
delete process.env.MONGO_URI;
process.env.JWT_SECRET_ADMIN = "t";
process.env.JWT_SECRET_USER = "t";

require("../models/admin.model");
require("../models/user.model");
require("../models/cart.model");

const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");

let decoded;
require("../services/firebase-admin").ensureFirebaseAdmin = () => ({
  apps: [{}],
  auth: () => ({ verifyIdToken: async () => decoded }),
});

const User = mongoose.model("User");
const Admin = mongoose.model("Admin");
const { firebaseLogin_post } = require("../controllers/auth.controller");
const { requireAdminLogin, requireUserLogin } = require("../middlewares/requireLogin");

const ID = "64b000000000000000000001";
let existing, saved;

const matches = (user, filter) =>
  Object.entries(filter).every(([key, value]) => {
    if (key === "$or") return value.some((part) => matches(user, part));
    // Same casts as the schema: "" becomes null for the Number phone field.
    if (key === "phoneNumber") return (user.phoneNumber ?? null) === (value === "" ? null : Number(value));
    if (key === "email") return user.email === value.toLowerCase();
    return user[key] === value;
  });
User.findOne = async (filter) => existing.find((user) => matches(user, filter)) || null;
User.prototype.save = async function () {
  await this.validate();
  saved.push(this);
  return this;
};
mongoose.model("User_Cart").prototype.save = async function () {
  return this;
};

const victim = (fields) =>
  User.hydrate({ _id: ID, name: "Victim", email: "victim@example.com", password: "hash", ...fields });

beforeEach(() => {
  existing = [];
  saved = [];
});

const call = (handler, req) =>
  new Promise((resolve, reject) => {
    const res = {
      code: 200,
      status(code) { this.code = code; return this; },
      json(body) { resolve({ code: this.code, body }); },
      cookie() {},
    };
    handler(req, res, (err) => (err ? reject(err) : resolve({ next: true, req })));
  });

const login = (token, body = {}) => {
  decoded = { uid: "attacker-uid", name: "New Person", ...token };
  return call(firebaseLogin_post, { body: { idToken: "x", ...body } });
};
const signedInAs = (result) => String(result.body.data.user._id);
const assertNewAccount = (result) => {
  assert.strictEqual(result.code, 200);
  assert.notStrictEqual(signedInAs(result), ID);
  assert.strictEqual(existing[0].firebaseUid, undefined);
};

test("body email only does not link or get stored", async () => {
  existing = [victim({ phoneNumber: 919876543210 })];
  const result = await login({}, { email: "victim@example.com" });
  assertNewAccount(result);
  assert.strictEqual(result.body.data.user.email, "user_attacker-uid@placeholder.local");
});

test("body phone only does not link or get stored", async () => {
  existing = [victim({ phoneNumber: 919876543210 })];
  const result = await login({}, { phoneNumber: "919876543210" });
  assertNewAccount(result);
  assert.strictEqual(saved.at(-1).phoneNumber, undefined);
});

test("unverified token email does not link or get stored", async () => {
  existing = [victim()];
  const result = await login({ email: "victim@example.com", email_verified: false });
  assertNewAccount(result);
  assert.strictEqual(result.body.data.user.email, "user_attacker-uid@placeholder.local");
});

test("verified email links, and body phone is not stored on the account", async () => {
  existing = [victim()];
  const result = await login({ email: "Victim@Example.com", email_verified: true }, { phoneNumber: "911111111111" });
  assert.strictEqual(signedInAs(result), ID);
  assert.strictEqual(existing[0].firebaseUid, "attacker-uid");
  assert.strictEqual(existing[0].phoneNumber, undefined);
});

test("verified phone links", async () => {
  existing = [victim({ phoneNumber: 919876543210 })];
  const result = await login({ phone_number: "+919876543210" });
  assert.strictEqual(signedInAs(result), ID);
  assert.strictEqual(existing[0].firebaseUid, "attacker-uid");
});

test("known firebaseUid signs in whatever else is sent", async () => {
  existing = [victim({ firebaseUid: "attacker-uid" })];
  const result = await login({}, { email: "other@example.com" });
  assert.strictEqual(signedInAs(result), ID);
});

test("a phone sign-in with no phone match never matches a phone-less account", async () => {
  existing = [victim()];
  assertNewAccount(await login({ phone_number: "+" }));
});

test("new account without a verified phone or email is valid and has no phone", async () => {
  const result = await login({});
  assert.strictEqual(result.code, 200);
  assert.strictEqual(saved.at(-1).phoneNumber, undefined);
});

test("phone stays required for password accounts", async () => {
  const user = new User({ name: "A", email: "a@example.com", password: "hash" });
  await assert.rejects(user.validate(), /phoneNumber/);
});

const userReq = () => ({ cookies: { user_token: jwt.sign({ _id: ID }, "t") } });
const found = (doc) => () => ({ select: () => Promise.resolve(doc) });

test("requireUserLogin does not log the token", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  User.findById = found({ _id: ID });
  assert.ok((await call(requireUserLogin, userReq())).next);
  assert.strictEqual(log.mock.callCount(), 0);
});

test("requireUserLogin rejects a deleted user", async (t) => {
  t.mock.method(console, "log", () => {});
  User.findById = found(null);
  assert.strictEqual((await call(requireUserLogin, userReq())).code, 401);
});

const adminToken = jwt.sign({ _id: ID }, "t");
const admin = (method, { cookie, bearer }) => {
  Admin.findById = found({ _id: ID });
  return call(requireAdminLogin, {
    method,
    cookies: cookie ? { admin_token: cookie } : {},
    headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
  });
};

test("cookie-only writes are rejected", async () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    assert.strictEqual((await admin(method, { cookie: adminToken })).code, 401, method);
  }
});

test("a write is judged on the Bearer token, not the cookie", async () => {
  assert.ok((await admin("POST", { bearer: adminToken })).next);
  assert.ok((await admin("POST", { cookie: "stale", bearer: adminToken })).next);
  assert.strictEqual((await admin("POST", { cookie: adminToken, bearer: "bad" })).code, 401);
});

test("cookie-only reads still pass", async () => {
  for (const method of ["GET", "HEAD"]) {
    assert.ok((await admin(method, { cookie: adminToken })).next, method);
  }
});
