const assert = require("node:assert");

// The controller calls dotenv at load; never let a real .env (live database) in.
require("dotenv").config = () => ({});
Object.assign(process.env, {
  RAZORPAY_KEY_ID: "rzp_test_fake",
  RAZORPAY_KEY_SECRET: "FAKE_RZP_SECRET",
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
const ProductVariant = require("../models/product_varient");
const { razorpayInstance } = require("../utility");
const router = require("../routes/order.routes");

const model = (name) => mongoose.model(name);
const Order = model("User_Order");
const Product = model("Product");
const id = () => String(new mongoose.Types.ObjectId());
const ME = id();
const PRODUCT = id();
const VARIANT = id();

let saved, payment, variant, cartCleared;
model("User").findById = () => ({ select: async () => ({ _id: ME }) });
let cartFilter;
model("User_Cart").findOne = async (filter) => {
  cartFilter = filter;
  return { save: async () => (cartCleared = true) };
};
Order.init = async () => {};
const get = (o, path) => path.split(".").reduce((v, k) => v?.[k], o);
const matches = (o, f) =>
  Object.entries(f).every(([k, c]) => {
    if (k === "$or") return c.some((x) => matches(o, x));
    const v = get(o, k);
    if (c && c.$in !== undefined) return c.$in.includes(v);
    if (c && c.$ne !== undefined) return v !== c.$ne;
    if (c && c.$exists !== undefined) return (v !== undefined) === c.$exists;
    return v === c;
  });
Order.findOne = async (f) => saved.find((o) => matches(o, f)) || null;
Order.updateMany = async (f, update) =>
  saved.filter((o) => matches(o, f)).forEach((o) => Object.assign(o, update));
Order.create = async (data) => {
  saved.push(data);
  return { ...data, populate: async () => {} };
};
Product.findById = () => {
  const product = {
    _id: PRODUCT,
    productTitle: "Ring",
    calculatedPrice: 1000,
    priceBreakdown: { lastCalculated: new Date(), components: [], metalRate: 1, metalCost: 1 },
    save: async () => {},
  };
  return { populate: async () => product, then: (ok) => ok(product) };
};
ProductVariant.findById = async () => variant;
razorpayInstance.payments.fetch = async () => {
  if (!payment) throw new Error("gateway down");
  return payment;
};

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

afterEach(() => vi.restoreAllMocks());

beforeEach(() => {
  saved = [];
  cartCleared = false;
  payment = { order_id: "order_1", amount: 200000, currency: "INR", status: "captured" };
  variant = null;
});

const verify = (extra = {}, { paymentId = "pay_1", orderId = "order_1" } = {}) =>
  fetch(`http://127.0.0.1:${server.address().port}/rzp/payment-verification`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: `user_token=${jwt.sign({ _id: ME }, "FAKE_USER_SECRET")}`,
    },
    body: JSON.stringify({
      orderCreationId: orderId,
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
      razorpaySignature: crypto
        .createHmac("sha256", "FAKE_RZP_SECRET")
        .update(`${orderId}|${paymentId}`)
        .digest("hex"),
      products: [{ product: PRODUCT, quantity: 2 }],
      shippingAddress: { address: "x" },
      payment_mode: "ONLINE",
      payment_status: "COMPLETE",
      ...extra,
    }),
    signal: AbortSignal.timeout(3000),
  });

const notPaid = async (res) => {
  assert.strictEqual(res.status, 400);
  assert.strictEqual(saved.length, 1);
  assert.strictEqual(saved[0].payment_status, "PENDING");
  assert.strictEqual(saved[0].razorpayPaymentId, undefined);
  assert.strictEqual(saved[0].paymentGatewayResponse.paymentId, "pay_1");
  assert.strictEqual(cartCleared, false);
};

test("a captured payment of the full total completes the order", async () => {
  assert.strictEqual((await verify()).status, 200);
  assert.strictEqual(saved[0].payment_status, "COMPLETE");
  assert.strictEqual(saved[0].razorpayPaymentId, "pay_1");
  assert.strictEqual(cartCleared, true);
});

for (const [name, change] of [
  ["underpaid", { amount: 100 }],
  ["wrong currency", { currency: "USD" }],
  ["not captured", { status: "authorized" }],
  ["another Razorpay order", { order_id: "order_9" }],
]) {
  test(`${name} is stored for review, not paid`, async () => {
    Object.assign(payment, change);
    await notPaid(await verify());
  });
}

test("a gateway outage keeps the payment for review", async () => {
  payment = null;
  await notPaid(await verify());
});

test("inflated discount or negative shipping cannot lower the total", async () => {
  payment.amount = 100;
  await notPaid(await verify({ discountAmount: 1999, shippingAmount: -0 }));
  saved = [];
  await notPaid(await verify({ shippingAmount: -1999 }));
});

test("one payment, or one Razorpay order, makes one order", async () => {
  await verify();
  assert.strictEqual((await verify()).status, 409);
  assert.strictEqual((await verify({}, { paymentId: "pay_2" })).status, 409);
  assert.strictEqual(saved.length, 1);
});

test("an order paid before this change cannot be replayed", async () => {
  saved.push({ cc_orderId: "order_1", payment_status: "COMPLETE" });
  assert.strictEqual((await verify()).status, 409);
});

const ownVariant = (extra) => ({
  _id: VARIANT,
  productId: PRODUCT,
  calculatedPrice: 5000,
  grossWeight: 9,
  netWeight: 8,
  priceBreakdown: { components: [], metalRate: 2, metalCost: 16, subtotal: 5000, totalPrice: 5000 },
  ...extra,
});
const withVariant = { products: [{ product: PRODUCT, quantity: 1, variant: VARIANT }] };

test("a variant is charged its own price", async () => {
  variant = ownVariant();
  payment.amount = 500000;
  assert.strictEqual((await verify(withVariant)).status, 200);
  assert.strictEqual(saved[0].grandTotal, 5000);
  assert.strictEqual(saved[0].items[0].netWeight, 8);
});

test("another product's variant, a missing one or an unpriced one is refused", async () => {
  for (const v of [
    ownVariant({ productId: id() }),
    null,
    ownVariant({ calculatedPrice: 0, calculatePrice: async () => {} }),
  ]) {
    variant = v;
    saved = [];
    assert.strictEqual((await verify(withVariant)).status, 500);
    assert.strictEqual(saved.filter((o) => o.payment_status === "COMPLETE").length, 0);
  }
});

test("a payment is recorded even when the order cannot be built", async () => {
  variant = null;
  assert.strictEqual((await verify(withVariant)).status, 500);
  assert.strictEqual(saved.length, 1);
  assert.strictEqual(saved[0].payment_status, "PENDING");
  assert.strictEqual(saved[0].paymentGatewayResponse.paymentId, "pay_1");
});

test("retrying after capture completes the order and closes the review record", async () => {
  payment.status = "authorized";
  await verify();
  await verify();
  assert.strictEqual(saved.length, 1);
  payment.status = "captured";
  assert.strictEqual((await verify()).status, 200);
  assert.deepStrictEqual(saved.map((o) => o.payment_status), ["FAILED", "COMPLETE"]);
  assert.strictEqual((await verify()).status, 409);
});

for (const [name, extra] of [
  ["a null variant", { products: [{ product: PRODUCT, quantity: 2, variant: null }] }],
  ["an empty variant", { products: [{ product: PRODUCT, quantity: 2, variant: "" }] }],
]) {
  test(`${name} is accepted`, async () => {
    assert.strictEqual((await verify(extra)).status, 200);
  });
}

test("the whole shipping address is kept", async () => {
  const shippingAddress = { name: "A", phone: "1", city: "C", state: "S", address: "x", pincode: "400001" };
  assert.strictEqual((await verify({ shippingAddress })).status, 200);
  assert.deepStrictEqual(saved[0].shippingAddress, shippingAddress);
});

// The mocks skip the schema, so check the review record against the real one.
const assertStorable = (record) =>
  assert.strictEqual(new Order(record).validateSync(), undefined);

test("an order-number collision still records the payment", async () => {
  let calls = 0;
  const create = Order.create;
  onTestFinished(() => (Order.create = create));
  Order.create = async (data) => {
    if (calls++ === 0)
      throw Object.assign(new Error("E11000"), { code: 11000, keyPattern: { orderNumber: 1 } });
    return create(data);
  };
  assert.strictEqual((await verify()).status, 500);
  assert.strictEqual(saved.length, 1);
  assert.strictEqual(saved[0].orderNumber, "REVIEW-pay_1");
  assertStorable(saved[0]);
});

test("the review record is storable whatever the address holds", async () => {
  variant = null;
  await verify({ ...withVariant, shippingAddress: { pincode: "abc" } });
  assertStorable(saved[0]);
  assert.strictEqual(saved[0].paymentGatewayResponse.shippingAddress.pincode, "abc");
});

test("only the buyer's cart is emptied", async () => {
  await verify();
  assert.deepStrictEqual(cartFilter, { userId: ME });
});

test("a review record resolved by hand cannot be paid for again", async () => {
  payment.status = "authorized";
  await verify();
  saved[0].payment_status = "COMPLETE";
  payment.status = "captured";
  assert.strictEqual((await verify()).status, 409);
  assert.strictEqual(saved.length, 1);
});

test("losing a race for the order number leaves no false review record", async () => {
  const create = Order.create;
  onTestFinished(() => (Order.create = create));
  Order.create = async () => {
    saved.push({ razorpayPaymentId: "pay_1", cc_orderId: "order_1", payment_status: "COMPLETE" });
    throw Object.assign(new Error("E11000"), { code: 11000, keyPattern: { orderNumber: 1 } });
  };
  assert.strictEqual((await verify()).status, 409);
  assert.strictEqual(saved.length, 1);
});

for (const step of ["findOne", "save"]) {
  test(`a cart ${step} failure does not fail a paid order`, async () => {
    const findCart = model("User_Cart").findOne;
    const findProduct = Product.findById;
    onTestFinished(() => Object.assign(model("User_Cart"), { findOne: findCart }));
    onTestFinished(() => (Product.findById = findProduct));
    const boom = async () => {
      throw Object.assign(new Error("E11000 cart"), { code: 11000 });
    };
    model("User_Cart").findOne = step === "findOne" ? boom : async () => ({ save: boom });
    let productSaves = 0;
    Product.findById = () => {
      const query = findProduct();
      return { ...query, then: (ok) => query.then((p) => ok({ ...p, save: async () => productSaves++ })) };
    };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    assert.strictEqual((await verify()).status, 200);
    assert.strictEqual(productSaves, 1);
    assert.ok(log.mock.calls.some((c) => c.includes("E11000 cart")));
  });
}

const failRecoveryLookup = () => {
  const findOne = Order.findOne;
  onTestFinished(() => (Order.findOne = findOne));
  // Only the lookup after a failed createOrder() filters on the payment id alone.
  Order.findOne = async (f) => {
    if (f.razorpayPaymentId) throw new Error("lookup down");
    return findOne(f);
  };
};

test("a failed recovery lookup still records the payment", async () => {
  failRecoveryLookup();
  assert.strictEqual((await verify(withVariant)).status, 500);
  assert.strictEqual(saved.length, 1);
  assert.strictEqual(saved[0].paymentGatewayResponse.paymentId, "pay_1");
});

test("with the database down the payment id is still logged", async () => {
  failRecoveryLookup();
  const create = Order.create;
  onTestFinished(() => (Order.create = create));
  Order.create = async () => {
    throw new Error("db down");
  };
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  assert.strictEqual((await verify(withVariant)).status, 500);
  assert.ok(
    log.mock.calls.some(
      (c) => c[0] === "Unrecorded Razorpay payment:" && c[1] === "pay_1"
    )
  );
});

const captureLogs = () => {
  const logs = ["warn", "error"].map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
  return (paymentId) =>
    logs.flatMap((l) => l.mock.calls).filter((c) => c.includes(paymentId)).length;
};

test("a second payment on a paid Razorpay order is logged for refund", async () => {
  await verify();
  const logged = captureLogs();
  assert.strictEqual((await verify({}, { paymentId: "pay_2" })).status, 409);
  assert.strictEqual(logged("pay_2"), 1);
  assert.strictEqual(saved.length, 1);
});

for (const [name, record] of [
  ["a completed order", { razorpayPaymentId: "pay_1" }],
  ["a resolved review record", { paymentGatewayResponse: { paymentId: "pay_1" } }],
]) {
  test(`resubmitting the payment of ${name} is not logged`, async () => {
    saved.push({ cc_orderId: "order_1", payment_status: "COMPLETE", ...record });
    const logged = captureLogs();
    assert.strictEqual((await verify()).status, 409);
    assert.strictEqual(logged("pay_1"), 0);
  });
}

test("a payment on an older order with no payment id is logged", async () => {
  saved.push({ cc_orderId: "order_1", payment_status: "COMPLETE" });
  const logged = captureLogs();
  assert.strictEqual((await verify()).status, 409);
  assert.strictEqual(logged("pay_1"), 1);
});

test("a failed first lookup still logs the payment id", async () => {
  const findOne = Order.findOne;
  onTestFinished(() => (Order.findOne = findOne));
  Order.findOne = async () => {
    throw new Error("db down");
  };
  const logged = captureLogs();
  assert.strictEqual((await verify()).status, 500);
  assert.strictEqual(logged("pay_1"), 1);
});

test("failing to close the review record does not fail a paid order", async () => {
  const updateMany = Order.updateMany;
  onTestFinished(() => (Order.updateMany = updateMany));
  Order.updateMany = async () => {
    throw new Error("db down");
  };
  const logged = captureLogs();
  assert.strictEqual((await verify()).status, 200);
  assert.strictEqual(cartCleared, true);
  assert.strictEqual(logged("pay_1"), 1);
});

test("failing to load the order details does not fail a paid order", async () => {
  const create = Order.create;
  onTestFinished(() => (Order.create = create));
  Order.create = async (data) => ({
    ...(await create(data)),
    populate: async () => {
      throw new Error("db down");
    },
  });
  const logged = captureLogs();
  assert.strictEqual((await verify()).status, 200);
  assert.strictEqual(logged("pay_1"), 1);
});
