// The controller calls dotenv at load; never let a real .env (live database) in.
require("dotenv").config = () => ({});
Object.assign(process.env, {
  JWT_SECRET_USER: "FAKE_USER_SECRET",
  JWT_SECRET_ADMIN: "FAKE_ADMIN_SECRET",
  RAZORPAY_KEY_ID: "rzp_test_fake",
  RAZORPAY_KEY_SECRET: "FAKE_RZP_SECRET",
});

for (const m of ["admin", "user", "cart", "order", "product", "coupon", "notification", "constant"])
  require(`../models/${m}.model`);

const crypto = require("crypto");
const express = require("express");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryServer } = require("mongodb-memory-server");
const { razorpayInstance } = require("../utility");
const router = require("../routes/order.routes");

const model = (name) => mongoose.model(name);
const Order = model("User_Order");
const Product = model("Product");
const User = model("User");
const oid = () => new mongoose.Types.ObjectId();
const ME = oid();
const PRODUCT = String(oid());

let mongod, payment;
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
razorpayInstance.payments.fetch = async () => payment;

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use(router);

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Order.init();
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

beforeEach(async () => {
  payment = { order_id: "order_1", amount: 200000, currency: "INR", status: "captured" };
  await Promise.all([Order, User].map((m) => m.deleteMany({})));
  await User.collection.insertOne({ _id: ME });
});

afterEach(() => vi.restoreAllMocks());

const post = (url, body) =>
  request(app)
    .post(url)
    .set("Cookie", `user_token=${jwt.sign({ _id: String(ME) }, "FAKE_USER_SECRET")}`)
    .send(body);

const items = (...quantities) => quantities.map((quantity) => ({ product: PRODUCT, quantity }));

const verify = (extra = {}) =>
  post("/rzp/payment-verification", {
    orderCreationId: "order_1",
    razorpayOrderId: "order_1",
    razorpayPaymentId: "pay_1",
    razorpaySignature: crypto
      .createHmac("sha256", "FAKE_RZP_SECRET")
      .update("order_1|pay_1")
      .digest("hex"),
    products: items(2),
    shippingAddress: { address: "x" },
    payment_mode: "ONLINE",
    payment_status: "COMPLETE",
    ...extra,
  });

const ccavenue = (products, extra = {}) =>
  post("/ccavenue-createOrder", { products, shippingAddress: { address: "x" }, ...extra });

const saved = () => Order.find().lean();

describe("a wrong Razorpay signature", () => {
  for (const [name, extra] of [
    ["COD and an empty list", { payment_mode: "COD", products: [] }],
    ["COD and products", { payment_mode: "COD" }],
    ["ONLINE and an empty list", { products: [] }],
    ["ONLINE and products", {}],
  ]) {
    test(`with ${name} saves nothing and logs the payment id`, async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const res = await verify({ ...extra, razorpaySignature: "forged" });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe("Transaction not legit!.");
      expect(await saved()).toEqual([]);
      expect(warn.mock.calls).toEqual([["Razorpay signature mismatch:", "pay_1"]]);
    });
  }
});

describe("CCAvenue quantities", () => {
  for (const quantity of [2, "2"]) {
    test(`${JSON.stringify(quantity)} works`, async () => {
      expect((await ccavenue(items(quantity))).status).toBe(200);
      expect(await saved()).toMatchObject([{ grandTotal: 2000, items: [{ quantity: 2 }] }]);
    });
  }

  for (const [name, products] of [
    ...[1.5, 0.5, 0, -1, "1.5", "abc", "", null, true, [2], undefined].map((q) => [
      `quantity ${JSON.stringify(q)}`,
      items(q),
    ]),
    ["a cart mixing 5 and -1", items(5, -1)],
    ["a null list item", [null]],
  ]) {
    test(`${name} is refused`, async () => {
      const res = await ccavenue(products);
      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe("Invalid quantity.");
      expect(await saved()).toEqual([]);
    });
  }

  test("a non-array product list is still answered", async () => {
    expect((await ccavenue("abc")).status).toBe(500);
    expect(await saved()).toEqual([]);
  });
});

describe("Razorpay quantities", () => {
  test("2 completes the order", async () => {
    expect((await verify()).status).toBe(200);
    expect(await saved()).toMatchObject([{ payment_status: "COMPLETE", items: [{ quantity: 2 }] }]);
  });

  // The amount paid matches the bad total, so only the quantity can stop the order.
  for (const [name, products, rupees] of [
    ["1.5", items(1.5), 1500],
    ["0.5", items(0.5), 500],
    ["-1", items(-1), -1000],
    ["5 and -1", items(5, -1), 4000],
  ]) {
    test(`a captured payment with quantity ${name} leaves one review record`, async () => {
      payment.amount = rupees * 100;
      vi.spyOn(console, "error").mockImplementation(() => {});
      for (let attempt = 0; attempt < 2; attempt++) {
        expect((await verify({ products })).status).toBe(500);
        const records = await saved();
        expect(records).toMatchObject([
          {
            orderNumber: "REVIEW-pay_1",
            payment_status: "PENDING",
            paymentGatewayResponse: { paymentId: "pay_1" },
          },
        ]);
        expect(records[0].items).toEqual([]);
      }
    });
  }
});

test("an old order with a fractional quantity can still be cancelled", async () => {
  const { insertedId } = await Order.collection.insertOne({
    buyer: ME,
    payment_mode: "ONLINE",
    payment_status: "PENDING",
    order_status: "PLACED",
    items: [{ _id: oid(), product: oid(), productTitle: "Ring", quantity: 1.5, price: 1000, lineTotal: 1500 }],
  });
  await (await Order.findById(insertedId)).updateStatus("CANCELLED_BY_ADMIN");
  expect(await saved()).toMatchObject([{ order_status: "CANCELLED_BY_ADMIN" }]);
});

describe("an empty coupon", () => {
  const noDiscount = { discountAmount: 0, grandTotal: 2000 };

  test("completes a captured Razorpay order with no discount", async () => {
    expect((await verify({ coupon_applied: "", discountAmount: 500 })).status).toBe(200);
    const records = await saved();
    expect(records).toMatchObject([{ payment_status: "COMPLETE", ...noDiscount }]);
    expect(records[0].coupon_applied).toBeNull();
  });

  test("keeps one review record when the Razorpay amount does not match", async () => {
    payment.amount = 100;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await verify({ coupon_applied: "" })).body.error.message).toMatch("could not be verified");
    expect(await saved()).toMatchObject([{ payment_status: "PENDING", ...noDiscount }]);
  });

  test("places a CCAvenue order with no discount", async () => {
    const res = await ccavenue(items(2), { coupon_applied: "", discountAmount: 500 });
    expect(res.status).toBe(200);
    const records = await saved();
    expect(records).toMatchObject([noDiscount]);
    expect(records[0].coupon_applied).toBeNull();
  });

  test("a malformed coupon is still refused by CCAvenue", async () => {
    expect((await ccavenue(items(2), { coupon_applied: "abc" })).status).toBe(400);
    expect(await saved()).toEqual([]);
  });
});

describe("a Razorpay request the validator refuses", () => {
  const spy = () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    return vi.spyOn(console, "warn").mockImplementation(() => {});
  };

  for (const [name, extra] of [
    ['quantity "2"', { products: items("2") }],
    ["no payment_status", { payment_status: undefined }],
    ['coupon "abc"', { coupon_applied: "abc" }],
  ]) {
    test(`with ${name} logs the payment id once`, async () => {
      const warn = spy();
      const res = await verify(extra);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: expect.stringContaining("Validation error") });
      expect(await saved()).toEqual([]);
      expect(warn.mock.calls).toEqual([["Razorpay request refused:", "pay_1"]]);
    });
  }

  for (const [name, send] of [
    ["no payment id", () => verify({ razorpayPaymentId: undefined, payment_status: undefined })],
    ["a non-string payment id", () => verify({ razorpayPaymentId: { address: "x" } })],
    ["no body", () => post("/rzp/payment-verification")],
  ]) {
    test(`with ${name} is answered 400 and logs nothing`, async () => {
      const warn = spy();
      expect((await send()).status).toBe(400);
      expect(warn).not.toHaveBeenCalled();
    });
  }
});
