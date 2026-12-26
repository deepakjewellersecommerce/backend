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

describe("one Razorpay payment leaves one review record", () => {
  const spy = () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    return vi.spyOn(console, "warn").mockImplementation(() => {});
  };
  const refused = (res) => {
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe("Payment could not be verified. Please contact support.");
  };
  const open = { orderNumber: "REVIEW-pay_1", payment_status: "PENDING" };
  const reported = { paymentId: "pay_1", amount: 100, currency: "INR", status: "captured" };

  test("sent three times with a wrong captured amount", async () => {
    const warn = spy();
    payment.amount = 100;
    for (let attempt = 0; attempt < 3; attempt++) refused(await verify());
    expect(await saved()).toMatchObject([{ ...open, paymentGatewayResponse: reported }]);
    expect(warn.mock.calls).toEqual(Array(3).fill(["Razorpay payment needs review:", "pay_1"]));
  });

  test("sent 5 times in parallel", async () => {
    spy();
    payment.amount = 100;
    for (const res of await Promise.all(Array.from({ length: 5 }, () => verify()))) refused(res);
    expect(await saved()).toMatchObject([open]);
  });

  test("an older review record with a DJ number gets no second one", async () => {
    spy();
    payment.amount = 100;
    await Order.collection.insertOne({
      orderNumber: "DJ202611000001",
      buyer: ME,
      payment_mode: "ONLINE",
      payment_status: "PENDING",
      cc_orderId: "order_1",
      paymentGatewayResponse: { paymentId: "pay_1" },
    });
    refused(await verify());
    expect(await saved()).toMatchObject([
      { orderNumber: "DJ202611000001", paymentGatewayResponse: reported },
    ]);
  });

  for (const [name, firstTry] of [
    ["an authorized payment", () => (payment.status = "authorized")],
    [
      "a gateway outage",
      () => vi.spyOn(razorpayInstance.payments, "fetch").mockRejectedValueOnce(new Error("down")),
    ],
  ]) {
    test(`after ${name}, the record shows what was captured`, async () => {
      spy();
      payment.amount = 100;
      firstTry();
      refused(await verify());
      payment.status = "captured";
      refused(await verify());
      expect(await saved()).toMatchObject([{ ...open, paymentGatewayResponse: reported }]);
    });
  }

  test("a slower request from before capture does not hide the capture", async () => {
    spy();
    const create = Order.createWithSnapshots;
    vi.spyOn(Order, "createWithSnapshots").mockImplementationOnce(async (...args) => {
      // The first request has found no record yet; the second one now saves it.
      payment = { ...payment, status: "captured" };
      refused(await verify());
      return create.apply(Order, args);
    });
    payment = { ...payment, amount: 100, status: "authorized" };
    refused(await verify());
    expect(await saved()).toMatchObject([{ ...open, paymentGatewayResponse: reported }]);
  });

  test("a record from an unbuildable order keeps its items and error", async () => {
    spy();
    payment.amount = 100;
    expect((await verify({ products: items(1.5) })).status).toBe(500);
    refused(await verify());
    expect(await saved()).toMatchObject([
      {
        ...open,
        paymentGatewayResponse: {
          ...reported,
          items: [{ quantity: 1.5 }],
          shippingAddress: { address: "x" },
          error: "Quantity must be a whole number.",
        },
      },
    ]);
  });

  test("mismatched twice, then the right amount completes the order", async () => {
    spy();
    payment.amount = 100;
    refused(await verify());
    refused(await verify());
    payment.amount = 200000;
    expect((await verify()).status).toBe(200);
    const records = await Order.find().sort({ payment_status: 1 }).lean();
    expect(records).toMatchObject([
      { payment_status: "COMPLETE", orderNumber: expect.stringMatching(/^DJ\d+$/) },
      { payment_status: "FAILED", orderNumber: "REVIEW-pay_1" },
    ]);
  });

  test("two payments on one Razorpay order each keep a record", async () => {
    spy();
    payment.amount = 100;
    const second = {
      razorpayPaymentId: "pay_2",
      razorpaySignature: crypto
        .createHmac("sha256", "FAKE_RZP_SECRET")
        .update("order_1|pay_2")
        .digest("hex"),
    };
    for (const extra of [{}, second, {}, second]) refused(await verify(extra));
    expect((await saved()).map((o) => o.orderNumber).sort()).toEqual([
      "REVIEW-pay_1",
      "REVIEW-pay_2",
    ]);
  });
});
