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
