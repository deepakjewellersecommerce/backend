const { test, before, after } = require("node:test");
const assert = require("node:assert");

// The controller calls dotenv at load; never let a real .env (live database) in.
require("dotenv").config = () => ({});
delete process.env.CCAVENUE_WORKING_KEY;
delete process.env.CCAVENUE_ACCESS_CODE;

require("../models/user.model");
require("../models/cart.model");
require("../models/order.model");
require("../models/product.model");

const crypto = require("crypto");
const express = require("express");
const ccav = require("../utility/ccavutil");
const controller = require("../controllers/order.controller");

const WORKING_KEY = "FAKE_WORKING_KEY";
const ACCESS_CODE = "FAKE_ACCESS_CODE";
const keyBase64 = crypto.createHash("md5").update(WORKING_KEY).digest("base64");
const ivBase64 = Buffer.from([...Array(16).keys()]).toString("base64");

const ORDER_ID = "a".repeat(24);
require("mongoose").model("User_Order").findOne = async () => ({
  payment_mode: "ONLINE",
  payment_status: "PENDING",
  grandTotal: 10,
});

const app = express();
app.use(express.text({ type: () => true }));
app.use((req, res, next) => ((req.user = { _id: "b".repeat(24) }), next()));
app.post("/request", controller.ccavenuerequesthandler);
app.post("/response", controller.ccavenueresponsehandler);
let server;

before(() => new Promise((resolve) => (server = app.listen(0, resolve))));
after(() => {
  server.closeAllConnections();
  server.close();
});

const setEnv = (t, env) => {
  Object.assign(process.env, env);
  t.after(() => {
    delete process.env.CCAVENUE_WORKING_KEY;
    delete process.env.CCAVENUE_ACCESS_CODE;
  });
};

const post = (path, body) =>
  fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(3000),
  });

for (const [name, env] of [
  ["ccavenuerequesthandler", {}],
  ["ccavenuerequesthandler", { CCAVENUE_WORKING_KEY: WORKING_KEY }],
  ["ccavenuerequesthandler", { CCAVENUE_ACCESS_CODE: ACCESS_CODE }],
  ["ccavenueresponsehandler", {}],
]) {
  test(`${name} returns 503 with only [${Object.keys(env)}] set`, async (t) => {
    setEnv(t, env);
    let status;
    const res = {
      status: (code) => ((status = code), res),
      json: () => res,
    };
    await controller[name]({ on: () => {} }, res);
    assert.strictEqual(status, 503);
  });
}

// assert.ok with fixed messages: a failure must never print gateway values.
test("request handler builds the URL from the env values", async (t) => {
  setEnv(t, {
    CCAVENUE_WORKING_KEY: WORKING_KEY,
    CCAVENUE_ACCESS_CODE: ACCESS_CODE,
  });
  const res = await post("/request", `order_id=${ORDER_ID}`);
  assert.strictEqual(res.status, 200);
  const url = new URL(await res.text());
  assert.ok(
    url.searchParams.get("access_code") === ACCESS_CODE,
    "access_code is not the env value"
  );
  assert.ok(
    ccav.decrypt(url.searchParams.get("encRequest"), keyBase64, ivBase64) ===
      `order_id=${ORDER_ID}&amount=10.00&currency=INR`,
    "encRequest does not decrypt with the env working key"
  );
});

// A non-Success, non-Aborted status redirects without touching the database.
test("response handler decrypts with the env working key", async (t) => {
  setEnv(t, { CCAVENUE_WORKING_KEY: WORKING_KEY });
  const encResp = ccav.encrypt(
    `order_id=${ORDER_ID}&order_status=Failure`,
    keyBase64,
    ivBase64
  );
  const res = await post("/response", `encResp=${encResp}`);
  assert.strictEqual(res.status, 301);
});
