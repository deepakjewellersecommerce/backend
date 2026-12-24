const assert = require("node:assert");

// The controller calls dotenv at load; never let a real .env (live database) in.
require("dotenv").config = () => ({});
Object.assign(process.env, {
  CCAVENUE_WORKING_KEY: "FAKE_WORKING_KEY",
  CCAVENUE_ACCESS_CODE: "FAKE_ACCESS_CODE",
  JWT_SECRET_USER: "FAKE_USER_SECRET",
  JWT_SECRET_ADMIN: "FAKE_ADMIN_SECRET",
});

for (const m of ["admin", "user", "cart", "order", "product", "coupon", "notification"])
  require(`../models/${m}.model`);

const crypto = require("crypto");
const express = require("express");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const ccav = require("../utility/ccavutil");
const router = require("../routes/order.routes");

const model = (name) => mongoose.model(name);
const User = model("User");
const Order = model("User_Order");
const Cart = model("User_Cart");
const Product = model("Product");
const Coupon = model("Coupon");

const keyBase64 = crypto.createHash("md5").update("FAKE_WORKING_KEY").digest("base64");
const ivBase64 = Buffer.from([...Array(16).keys()]).toString("base64");

const id = () => String(new mongoose.Types.ObjectId());
const ME = id();
const OTHER = id();

// In-memory orders that really apply the filter, so "already paid" means something.
let orders, cartClears, created, coupon;
const matches = (doc, filter) =>
  Object.entries(filter).every(([k, v]) => String(doc[k]) === String(v));
const find = (filter) => Object.values(orders).find((o) => matches(o, filter)) || null;

User.findById = (userId) => ({ select: async () => ({ _id: userId }) });
Order.findOne = async (filter) => find(filter);
Order.findOneAndUpdate = async (filter, update) => {
  const doc = find(filter);
  if (doc) Object.assign(doc, update);
  return doc;
};
// The old handler's calls, so a red run fails on behaviour and not on a timeout.
Order.findByIdAndUpdate = async (orderId, update) =>
  orders[orderId] ? Object.assign(orders[orderId], update) : null;
Order.findByIdAndDelete = async (orderId) => delete orders[orderId];
Order.create = async (data) => ((created = data), { ...data, populate: async () => {} });
Cart.updateOne = async (filter, update) => {
  assert.deepStrictEqual(update, { $set: { products: [] } });
  cartClears.push(filter);
};
Cart.findOne = async (filter) => ({ save: async () => cartClears.push(filter) });
Product.findById = () => ({
  populate: async () => ({
    _id: ME,
    productTitle: "Ring",
    calculatedPrice: 1000,
    priceBreakdown: { lastCalculated: new Date(), components: [], metalRate: 1, metalCost: 1 },
  }),
});
Coupon.findById = async () => coupon;

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use(router);
let server;

beforeAll(() => new Promise((resolve) => (server = app.listen(0, resolve))));
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const order = (extra) => ({
  _id: id(),
  buyer: ME,
  payment_mode: "ONLINE",
  payment_status: "PENDING",
  grandTotal: 1500.5,
  shippingAddress: { address: "original" },
  ...extra,
});
let mine;
afterEach(() => vi.restoreAllMocks());

beforeEach(() => {
  mine = order();
  orders = { [mine._id]: mine };
  cartClears = [];
  created = undefined;
  coupon = null;
});

const post = (path, body, { user, type = "application/x-www-form-urlencoded" } = {}) =>
  fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": type,
      ...(user && { Cookie: `user_token=${jwt.sign({ _id: user }, "FAKE_USER_SECRET")}` }),
    },
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(3000),
  });
const request = (fields, user = ME) =>
  post("/ccavenuerequesthandler", new URLSearchParams(fields).toString(), { user });
const encrypted = async (res) =>
  new URL(await res.text()).searchParams.get("encRequest");
const callback = (encResp) => post("/ccavenueresponsehandler", `encResp=${encResp}`);
const reply = (extra) =>
  callback(
    ccav.encrypt(
      new URLSearchParams({
        order_id: mine._id,
        order_status: "Success",
        currency: "INR",
        amount: "1500.50",
        tracking_id: "T1",
        bank_ref_no: "B1",
        ...extra,
      }).toString(),
      keyBase64,
      ivBase64
    )
  );
const encryptBytes = (bytes) => {
  const c = crypto.createCipheriv(
    "aes-128-cbc",
    Buffer.from(keyBase64, "base64"),
    Buffer.from(ivBase64, "base64")
  );
  return Buffer.concat([c.update(bytes), c.final()]).toString("hex");
};
const unpaid = () => {
  assert.strictEqual(mine.payment_status, "PENDING");
  assert.strictEqual(cartClears.length, 0);
};

test("request ciphertext replayed as encResp is rejected", async () => {
  const res = await request({ order_id: mine._id, order_status: "Success", currency: "INR" });
  const back = await callback(await encrypted(res));
  assert.strictEqual(back.status, 400);
  unpaid();
});

test("a value cannot inject parameters; amount and currency come from the server", async () => {
  const res = await request({
    order_id: mine._id,
    amount: "1",
    currency: "USD",
    order_status: "Success",
    billing_name: "a&order_status=Success&amount=1",
    billing_address: "line1\nline2",
  });
  assert.strictEqual(res.status, 200);
  const enc = await encrypted(res);
  const p = new URLSearchParams(ccav.decrypt(enc, keyBase64, ivBase64));
  assert.strictEqual(p.get("order_status"), null);
  assert.strictEqual(p.get("billing_name"), "a&order_status=Success&amount=1");
  assert.strictEqual(p.get("billing_address"), "line1 line2");
  assert.deepStrictEqual(p.getAll("amount"), ["1500.50"]);
  assert.deepStrictEqual(p.getAll("currency"), ["INR"]);
  assert.strictEqual((await callback(enc)).status, 400);
  unpaid();
});

test("request handler refuses foreign, invalid, missing and non-payable orders", async () => {
  assert.strictEqual((await request({ order_id: mine._id }, OTHER)).status, 404);
  assert.strictEqual((await request({ order_id: "123456789012" })).status, 404);
  assert.strictEqual((await request({})).status, 404);
  assert.strictEqual((await request({ order_id: mine._id }, null)).status, 401);
  mine.payment_status = "COMPLETE";
  assert.strictEqual((await request({ order_id: mine._id })).status, 409);
  Object.assign(mine, { payment_status: "PENDING", payment_mode: "COD" });
  assert.strictEqual((await request({ order_id: mine._id })).status, 409);
});

test("Success pays once, clears the buyer's cart, keeps the shipping address", async () => {
  const res = await reply({ delivery_address: "elsewhere" });
  assert.strictEqual(res.status, 301);
  assert.strictEqual(res.headers.get("location"), "https://www.thetribes.in/#/cart");
  assert.strictEqual(mine.payment_status, "COMPLETE");
  assert.strictEqual(mine.cc_bankRefNo, "B1");
  assert.deepStrictEqual(mine.shippingAddress, { address: "original" });
  assert.deepStrictEqual(cartClears.map((f) => ({ userId: String(f.userId) })), [{ userId: ME }]);

  assert.strictEqual((await reply({ bank_ref_no: "B2" })).status, 301);
  assert.strictEqual(mine.cc_bankRefNo, "B1");
  assert.strictEqual(cartClears.length, 1);
});

test("a half-paise total is paid with the amount the request handler sent", async () => {
  mine.grandTotal = 1.005;
  const enc = await encrypted(await request({ order_id: mine._id }));
  const amount = new URLSearchParams(ccav.decrypt(enc, keyBase64, ivBase64)).get("amount");
  await reply({ amount });
  assert.strictEqual(mine.payment_status, "COMPLETE");
});

for (const [name, extra] of [
  ["amount", { amount: "1.00" }],
  ["currency", { currency: "USD" }],
  ["missing amount", { amount: "" }],
]) {
  test(`mismatched ${name} stays PENDING and is stored for review`, async () => {
    const res = await reply(extra);
    assert.strictEqual(res.status, 301);
    assert.strictEqual(res.headers.get("location"), "https://www.thetribes.in");
    unpaid();
    assert.strictEqual(mine.cc_orderId, mine._id);
    assert.strictEqual(mine.cc_bankRefNo, "B1");
    assert.deepStrictEqual(Object.keys(mine.paymentGatewayResponse).sort(), [
      "amount", "currency", "status", "tracking_id",
    ]);
  });
}

test("Aborted marks a pending order FAILED and keeps it", async () => {
  await reply({ order_status: "Aborted" });
  assert.strictEqual(orders[mine._id].payment_status, "FAILED");
});

test("Aborted or a mismatch cannot touch a paid order", async () => {
  mine.payment_status = "COMPLETE";
  await reply({ order_status: "Aborted" });
  await reply({ amount: "1.00" });
  assert.strictEqual(orders[mine._id].payment_status, "COMPLETE");
  assert.strictEqual(mine.cc_bankRefNo, undefined);
});

test("every bad payload gets the same 400 and the server keeps answering", async () => {
  const enc = (s) => ccav.encrypt(s, keyBase64, ivBase64);
  const ok = `order_id=${mine._id}&order_status=Success&currency=INR&amount=1500.50`;
  const bad = [
    "x=1",
    "encResp=deadbeef",
    "",
    `encResp=${enc(ok)}zz`,
    `encResp=a&encResp=b`,
    `encResp=${enc("order_status=Success")}`,
    `encResp=${enc("order_id=1&order_status=Success")}`,
    `encResp=${enc(`order_id=${mine._id}`)}`,
    `encResp=${enc(`${ok}&order_status=Aborted`)}`,
    `encResp=${enc(`${ok}&bank_ref_no=%00`)}`,
    `encResp=${enc(`${ok}&bank_ref_no=%ff`)}`,
    `encResp=${encryptBytes(Buffer.concat([Buffer.from(`${ok}&x=`), Buffer.from([0xff])]))}`,
    `encResp=${"a".repeat(40000)}`,
  ];
  const bodies = new Set();
  for (const body of bad) {
    const res = await post("/ccavenueresponsehandler", body);
    assert.strictEqual(res.status, 400, body.slice(0, 40));
    bodies.add(await res.text());
  }
  const json = await post("/ccavenueresponsehandler", '{"encResp":1}', { type: "application/json" });
  assert.strictEqual(json.status, 400);
  bodies.add(await json.text());
  assert.strictEqual(bodies.size, 1);
  unpaid();
  await reply();
  assert.strictEqual(mine.payment_status, "COMPLETE");
});

test("a raw & echoed in a field does not lose a genuine payment", async () => {
  const text = `order_id=${mine._id}&order_status=Success&currency=INR&amount=1500.50&billing_name=Smith & Sons`;
  await callback(ccav.encrypt(text, keyBase64, ivBase64));
  assert.strictEqual(mine.payment_status, "COMPLETE");
});

test("a literal % in a field we do not read does not lose a genuine payment", async () => {
  const text = `order_id=${mine._id}&order_status=Success&currency=INR&amount=1500.50&billing_name=50% off&x=%00&x=2`;
  await callback(ccav.encrypt(text, keyBase64, ivBase64));
  assert.strictEqual(mine.payment_status, "COMPLETE");
});

test("Success after Aborted keeps the bank references for review", async () => {
  await reply({ order_status: "Aborted" });
  const res = await reply();
  assert.strictEqual(res.headers.get("location"), "https://www.thetribes.in");
  assert.strictEqual(mine.payment_status, "FAILED");
  assert.strictEqual(mine.cc_bankRefNo, "B1");
  assert.strictEqual(mine.paymentGatewayResponse.tracking_id, "T1");
  assert.strictEqual(cartClears.length, 0);
});

test("a cart failure does not fail a recorded payment", async () => {
  vi.spyOn(Cart, "updateOne").mockImplementation(async () => {
    throw new Error("E11000");
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  assert.strictEqual((await reply()).status, 301);
  assert.strictEqual(mine.payment_status, "COMPLETE");
});

test("a database failure is a 500, not a bad payload", async () => {
  const real = Order.findOne;
  onTestFinished(() => (Order.findOne = real));
  vi.spyOn(console, "error").mockImplementation(() => {});
  Order.findOne = async () => {
    throw new Error("db down");
  };
  assert.strictEqual((await reply()).status, 500);
});

test("decrypt keeps a character that straddles the last block", () => {
  const text = `${"a".repeat(15)}é`;
  assert.strictEqual(ccav.decrypt(ccav.encrypt(text, keyBase64, ivBase64), keyBase64, ivBase64), text);
});

const createOrder = (amounts) =>
  post(
    "/ccavenue-createOrder",
    JSON.stringify({
      products: [{ product: ME, quantity: 2 }],
      shippingAddress: { name: "n" },
      ...amounts,
    }),
    { user: ME, type: "application/json" }
  );
const tenPercent = () =>
  new Coupon({
    couponCode: "TEN",
    couponType: "PERCENTAGE",
    couponAmount: 10,
    couponQuantity: 5,
    minCartAmount: 0,
    expiryDate: new Date(Date.now() + 864e5),
    createdBy: id(),
  });

test("an inflated discount is clamped to what the coupon allows", async () => {
  coupon = tenPercent();
  const res = await createOrder({ coupon_applied: id(), discountAmount: 1999, shippingAmount: 50 });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(created.discountAmount, 200);
  assert.strictEqual(created.grandTotal, 1850);
});

test("no coupon means no discount", async () => {
  await createOrder({ discountAmount: 1999 });
  assert.strictEqual(created.discountAmount, 0);
  assert.strictEqual(created.grandTotal, 2000);
});

test("empty amounts count as zero", async () => {
  const res = await createOrder({ discountAmount: "", shippingAmount: "", taxAmount: "" });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(created.grandTotal, 2000);
});

test("negative or non-numeric amounts are rejected", async () => {
  for (const bad of [
    { shippingAmount: -1999 },
    { taxAmount: -1 },
    { discountAmount: -5 },
    { shippingAmount: "50" },
    { taxAmount: "abc" },
  ]) {
    assert.strictEqual((await createOrder(bad)).status, 400, JSON.stringify(bad));
    assert.strictEqual(created, undefined);
  }
});
