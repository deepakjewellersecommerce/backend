const assert = require("node:assert");

// Stubs go in before any app require: no .env, no network, no database.
require("dotenv").config = () => ({});
delete process.env.MONGO_URI;
process.env.JWT_SECRET_ADMIN = "t";
process.env.JWT_SECRET_USER = "t";
process.env.REDIS_ENABLED = "false";

require("../models/admin.model");
require("../models/role.model");
require("../models/user.model");
require("../models/cart.model");

const express = require("express");
const cookieParser = require("cookie-parser");
const request = require("supertest");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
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
let mongod, app;

// Stubbed: the cart model's unique index on products.productId rejects a second empty cart (separate bug).
mongoose.model("User_Cart").prototype.save = async function () {
  return this;
};

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  app = express();
  app.use(cookieParser());
  app.use(express.json());
  const ok = (req, res) => res.json({ ok: true });
  app.post("/firebase", firebaseLogin_post);
  app.get("/user", requireUserLogin, ok);
  app.all("/admin", requireAdminLogin, ok);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

afterEach(() => vi.restoreAllMocks());

beforeEach(async () => {
  await Promise.all([User.deleteMany({}), Admin.deleteMany({})]);
});

// Raw insert: some victims have no phone, which the schema refuses for password accounts.
const victim = (fields) =>
  User.collection.insertOne({
    _id: new mongoose.Types.ObjectId(ID), name: "Victim", email: "victim@example.com", password: "hash", ...fields,
  });
const stored = () => User.findById(ID).lean();

const login = (token, body = {}) => {
  decoded = { uid: "attacker-uid", name: "New Person", ...token };
  return request(app).post("/firebase").send({ idToken: "x", ...body });
};
const signedInAs = (result) => String(result.body.data.user._id);
const created = (result) => User.findById(signedInAs(result)).lean();
const assertNewAccount = async (result) => {
  assert.strictEqual(result.status, 200);
  assert.notStrictEqual(signedInAs(result), ID);
  assert.strictEqual((await stored()).firebaseUid, undefined);
};

test("body email only does not link or get stored", async () => {
  await victim({ phoneNumber: 919876543210 });
  const result = await login({}, { email: "victim@example.com" });
  await assertNewAccount(result);
  assert.strictEqual(result.body.data.user.email, "user_attacker-uid@placeholder.local");
});

test("body phone only does not link or get stored", async () => {
  await victim({ phoneNumber: 919876543210 });
  const result = await login({}, { phoneNumber: "919876543210" });
  await assertNewAccount(result);
  assert.strictEqual((await created(result)).phoneNumber, undefined);
});

test("unverified token email does not link or get stored", async () => {
  await victim({ phoneNumber: 919876543210 });
  const result = await login({ email: "victim@example.com", email_verified: false });
  await assertNewAccount(result);
  assert.strictEqual(result.body.data.user.email, "user_attacker-uid@placeholder.local");
});

test("verified email links, and body phone is not stored on the account", async () => {
  await victim();
  const result = await login({ email: "Victim@Example.com", email_verified: true }, { phoneNumber: "911111111111" });
  assert.strictEqual(signedInAs(result), ID);
  assert.strictEqual((await stored()).firebaseUid, "attacker-uid");
  assert.strictEqual((await stored()).phoneNumber, undefined);
});

test("verified phone links", async () => {
  await victim({ phoneNumber: 919876543210 });
  const result = await login({ phone_number: "+919876543210" });
  assert.strictEqual(signedInAs(result), ID);
  assert.strictEqual((await stored()).firebaseUid, "attacker-uid");
});

test("known firebaseUid signs in whatever else is sent", async () => {
  await victim({ firebaseUid: "attacker-uid" });
  const result = await login({}, { email: "other@example.com" });
  assert.strictEqual(signedInAs(result), ID);
});

test("a phone sign-in with no phone match never matches a phone-less account", async () => {
  await victim();
  await assertNewAccount(await login({ phone_number: "+" }));
});

test("new account without a verified phone or email is valid and has no phone", async () => {
  const result = await login({});
  assert.strictEqual(result.status, 200);
  assert.strictEqual((await created(result)).phoneNumber, undefined);
});

test("phone stays required for password accounts", async () => {
  const user = new User({ name: "A", email: "a@example.com", password: "hash" });
  await assert.rejects(user.validate(), /phoneNumber/);
});

const userGet = () => request(app).get("/user").set("Cookie", `user_token=${jwt.sign({ _id: ID }, "t")}`);

test("requireUserLogin does not log the token", async () => {
  await victim();
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  assert.strictEqual((await userGet()).status, 200);
  assert.strictEqual(log.mock.calls.length, 0);
});

test("requireUserLogin rejects a deleted user", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  assert.strictEqual((await userGet()).status, 401);
});

const admin = async (method, { cookie, bearer } = {}) => {
  const doc = (await Admin.findById(ID)) ||
    (await Admin.create({ _id: ID, name: "A", email: "admin@example.com", password: "x", isSuperAdmin: true }));
  const token = jwt.sign({ _id: ID, tokenVersion: doc.tokenVersion, purpose: "admin" }, "t");
  const req = request(app)[method]("/admin");
  if (cookie) req.set("Cookie", `admin_token=${cookie === true ? token : cookie}`);
  if (bearer) req.set("Authorization", `Bearer ${bearer === true ? token : bearer}`);
  return (await req).status;
};

test("cookie-only writes are rejected", async () => {
  for (const method of ["post", "put", "patch", "delete"]) {
    assert.strictEqual(await admin(method, { cookie: true }), 401, method);
  }
});

test("a write is judged on the Bearer token, not the cookie", async () => {
  assert.strictEqual(await admin("post", { bearer: true }), 200);
  assert.strictEqual(await admin("post", { cookie: "stale", bearer: true }), 200);
  assert.strictEqual(await admin("post", { cookie: true, bearer: "bad" }), 401);
});

test("cookie-only reads still pass", async () => {
  for (const method of ["get", "head"]) {
    assert.strictEqual(await admin(method, { cookie: true }), 200, method);
  }
});
