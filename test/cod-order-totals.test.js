// The controller calls dotenv at load; never let a real .env (live database) in.
require("dotenv").config = () => ({});
Object.assign(process.env, {
  JWT_SECRET_USER: "FAKE_USER_SECRET",
  JWT_SECRET_ADMIN: "FAKE_ADMIN_SECRET",
});

for (const m of ["admin", "user", "cart", "order", "product", "coupon", "notification", "constant"])
  require(`../models/${m}.model`);

const express = require("express");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryServer } = require("mongodb-memory-server");
const router = require("../routes/order.routes");

const model = (name) => mongoose.model(name);
const Order = model("User_Order");
const Product = model("Product");
const Coupon = model("Coupon");
const Constant = model("Constant");
const User = model("User");
const oid = () => new mongoose.Types.ObjectId();
const ME = oid();
const PRODUCT = String(oid());

let mongod, price, productSaves;
Product.findById = () => ({
  populate: async () => ({
    _id: PRODUCT,
    productTitle: "Ring",
    metalType: "GOLD_22K",
    calculatedPrice: price,
    priceBreakdown: { lastCalculated: new Date(), components: [], metalRate: 1, metalCost: 1 },
    save: async () => productSaves++,
  }),
});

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
  price = 1000;
  productSaves = 0;
  await Promise.all([Order, Coupon, Constant, User].map((m) => m.deleteMany({})));
  await User.collection.insertOne({ _id: ME });
});

const post = (url, body) =>
  request(app)
    .post(url)
    .set("Cookie", `user_token=${jwt.sign({ _id: String(ME) }, "FAKE_USER_SECRET")}`)
    .send(body);

const place = (extra = {}) =>
  post("/user/order/place", {
    products: [{ product: PRODUCT, quantity: 2 }],
    shippingAddress: { name: "A", address: "x", pincode: 400001 },
    payment_mode: "COD",
    ...extra,
  });

const constants = (values) =>
  Constant.create(Object.entries(values).map(([name, value]) => ({ name, value })));
const shippingRules = () => constants({ "purchase-threshold": "5000", "shipping-charges": "150" });
const verifyPan = () => User.collection.updateOne({ _id: ME }, { $set: { pan: { verified: true } } });
const coupon = (extra = {}) =>
  Coupon.create({
    couponCode: "TEN",
    couponAmount: 10,
    couponType: "PERCENTAGE",
    couponQuantity: 5,
    minCartAmount: 0,
    expiryDate: new Date(Date.now() + 86400000),
    createdBy: oid(),
    ...extra,
  });

const placed = async (extra) => {
  const res = await place(extra);
  expect(res.status).toBe(200);
  expect(res.body.status).toBe("success");
  expect(res.body.data.message).toBe("Order placed successfully.");
  return res.body.data.data;
};

const refused = async (extra, status, message) => {
  const res = await place(extra);
  expect(res.status).toBe(status);
  if (message) expect(res.body).toEqual({ status: "error", error: { code: status, message } });
  expect(await Order.countDocuments()).toBe(0);
  expect(productSaves).toBe(0);
};

describe("discount", () => {
  test("a forged discount without a coupon is ignored", async () => {
    const order = await placed({ discountAmount: 1999, grandTotal: 1 });
    expect(order).toMatchObject({ subtotal: 2000, discountAmount: 0, grandTotal: 2000 });
  });

  test("a valid coupon gives its own discount, whatever the browser says", async () => {
    const { _id } = await coupon();
    for (const discountAmount of [undefined, 0, 1999, -50, "1999"]) {
      const order = await placed({ coupon_applied: String(_id), discountAmount });
      expect(order).toMatchObject({ discountAmount: 200, grandTotal: 1800 });
    }
  });

  test("an expired or unknown coupon gives nothing", async () => {
    const { _id } = await coupon({ expiryDate: new Date(0) });
    for (const coupon_applied of [String(_id), String(oid())]) {
      const order = await placed({ coupon_applied, discountAmount: 500 });
      expect(order).toMatchObject({ discountAmount: 0, grandTotal: 2000 });
    }
  });

  test("an empty coupon means no coupon", async () => {
    const order = await placed({ coupon_applied: "", discountAmount: 500 });
    expect(order).toMatchObject({ discountAmount: 0, grandTotal: 2000 });
  });

  test("a malformed coupon id is refused", async () => {
    await refused({ coupon_applied: "nope" }, 400, "Invalid coupon.");
  });
});

describe("high value limits use the server total", () => {
  beforeEach(() => (price = 150000));

  test("a low browser total does not skip the PAN check", async () => {
    await refused({ grandTotal: 1, discountAmount: 299999 }, 403, "PAN_VERIFICATION_REQUIRED");
  });

  test("a low browser total does not skip the COD limit", async () => {
    await verifyPan();
    await refused({ grandTotal: 1 }, 400, "COD_LIMIT_EXCEEDED");
  });

  test("leaving out payment_mode does not skip the COD limit", async () => {
    await verifyPan();
    await refused({ payment_mode: undefined }, 400, "COD_LIMIT_EXCEEDED");
  });

  test("exactly the limit is accepted, one rupee over is not", async () => {
    price = 100000;
    expect((await placed()).grandTotal).toBe(200000);
    await Order.deleteMany({});
    await refused({ taxAmount: 1 }, 403, "PAN_VERIFICATION_REQUIRED");
  });

  test("a high browser total does not refuse a cheap order", async () => {
    price = 1000;
    expect((await placed({ grandTotal: 999999 })).grandTotal).toBe(2000);
  });
});

describe("shipping", () => {
  for (const [name, unit, shipping] of [
    ["below", 2499, 150],
    ["at", 2500, 0],
    ["above", 2501, 0],
  ]) {
    test(`${name} the threshold`, async () => {
      await shippingRules();
      price = unit;
      for (const shippingAmount of [undefined, 0, 9999, -9999]) {
        const order = await placed({ shippingAmount });
        expect(order).toMatchObject({ shippingAmount: shipping, grandTotal: unit * 2 + shipping });
      }
    });
  }

  test("the threshold is compared before the discount", async () => {
    await shippingRules();
    price = 2500;
    const { _id } = await coupon();
    const order = await placed({ coupon_applied: String(_id) });
    expect(order).toMatchObject({ shippingAmount: 0, grandTotal: 4500 });
  });

  for (const threshold of [undefined, "", "  ", "abc", "-1", "0", "0.00"]) {
    test(`threshold ${JSON.stringify(threshold)} means shipping is charged`, async () => {
      // Written past the schema, which refuses an empty value.
      if (threshold !== undefined)
        await Constant.collection.insertOne({ name: "purchase-threshold", value: threshold });
      await constants({ "shipping-charges": "150" });
      expect((await placed()).shippingAmount).toBe(150);
    });
  }

  for (const charges of [undefined, "", "abc", "-150"]) {
    test(`shipping-charges ${JSON.stringify(charges)} charges nothing`, async () => {
      if (charges !== undefined)
        await Constant.collection.insertOne({ name: "shipping-charges", value: charges });
      const log = vi.spyOn(console, "warn").mockImplementation(() => {});
      expect((await placed({ shippingAmount: 500 })).shippingAmount).toBe(0);
      expect(log).toHaveBeenCalled();
      log.mockRestore();
    });
  }
});

describe("tax", () => {
  test("a valid tax raises the total", async () => {
    expect((await placed({ taxAmount: 60 })).grandTotal).toBe(2060);
  });

  for (const taxAmount of [-1, "60", "abc", "NaN", true, {}]) {
    test(`tax ${JSON.stringify(taxAmount)} is refused`, async () => {
      await refused({ taxAmount }, 400, "Invalid order amounts.");
    });
  }
});

describe("cart contents", () => {
  for (const quantity of [-1, 0, 1.5, "abc", "-1", "1.5", "", null, true, [2], undefined]) {
    test(`quantity ${JSON.stringify(quantity)} is refused`, async () => {
      await refused(
        { products: [{ product: PRODUCT, quantity: 2 }, { product: PRODUCT, quantity }] },
        400
      );
    });
  }

  for (const [name, products] of [
    ["a malformed product id", [{ product: "nope", quantity: 1 }]],
    ["a missing product id", [{ quantity: 1 }]],
    ["a malformed variant id", [{ product: PRODUCT, quantity: 1, variant: "nope" }]],
    ["a non-array product list", "abc"],
  ]) {
    test(`${name} is refused`, () => refused({ products }, 400));
  }

  for (const products of [[], undefined, null]) {
    test(`product list ${JSON.stringify(products)} is an empty cart`, () =>
      refused({ products }, 400, "Cart is empty."));
  }

  test("extra fields, numeric strings and an empty variant still work", async () => {
    const order = await placed({
      products: [{ product: PRODUCT, quantity: "2", variant: "", price: 1, name: "Ring" }],
      payment_status: "whatever",
      extra: { a: 1 },
      coupon_applied: null,
      taxAmount: "",
    });
    expect(order).toMatchObject({ grandTotal: 2000, payment_status: "PENDING" });
    expect(order.shippingAddress.name).toBe("A");
  });
});

test("ONLINE is still refused here", async () => {
  const res = await place({ payment_mode: "ONLINE" });
  expect(res.status).toBe(400);
  expect(res.body.error.message).toMatch(/payment gateway/);
  expect(await Order.countDocuments()).toBe(0);
});

test("online checkout still takes the browser's shipping and capped discount", async () => {
  await shippingRules();
  const res = await post("/ccavenue-createOrder", {
    products: [{ product: PRODUCT, quantity: 2 }],
    shippingAddress: { address: "x" },
    discountAmount: 500,
    shippingAmount: 40,
  });
  expect(res.status).toBe(200);
  expect(res.body.data.order).toMatchObject({ discountAmount: 0, shippingAmount: 40, grandTotal: 2040 });
});
