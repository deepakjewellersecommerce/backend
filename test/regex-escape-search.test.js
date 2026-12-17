/**
 * Search endpoints must treat request input as literal text, not as a RegExp.
 *
 * Regression: product, order and user search passed `req.query` straight into
 * `$regex`. "a.c" matched "abc" too, and "(" or "[" made Mongo reject the
 * pattern (500).
 */

process.env.JWT_SECRET_ADMIN = process.env.JWT_SECRET_ADMIN || "regex-escape-test-admin-secret";

const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryServer } = require("mongodb-memory-server");

// Models the auth middleware and populate() calls depend on must be registered first.
require("../models/admin.model");
require("../models/role.model");
// order.controller resolves mongoose.model("User_Cart") at load time.
require("../models/cart.model");
const { User } = require("../models/user.model");
const { Product } = require("../models/product.model");
const { User_Order } = require("../models/order.model");
const productRoutes = require("../routes/product.routes");
const orderRoutes = require("../routes/order.routes");
const userRoutes = require("../routes/user.routes");

const Admin = mongoose.model("Admin");

let mongod;
let app;
let auth;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  app = express();
  app.use(express.json());
  app.use(productRoutes);
  app.use(orderRoutes);
  app.use(userRoutes);

  const admin = await Admin.create({
    name: "Regex Admin",
    email: "regex-admin@regex.test",
    password: "x",
    isSuperAdmin: true,
  });
  const token = jwt.sign(
    { _id: String(admin._id), tokenVersion: admin.tokenVersion, purpose: "admin" },
    process.env.JWT_SECRET_ADMIN,
    { expiresIn: "5m" }
  );
  auth = `Bearer ${token}`;
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

beforeEach(async () => {
  await Promise.all([
    Product.deleteMany({}),
    User_Order.deleteMany({}),
    User.deleteMany({}),
  ]);
  // Raw inserts keep the fixtures small; the search code only reads these fields.
  await Product.collection.insertMany([
    { productTitle: "Ring a.c Gold", skuNo: "RNG-LIT-1", productSlug: "ring-a-c-gold", isActive: true },
    { productTitle: "Ring abc Gold", skuNo: "RNG-ABC-2", productSlug: "ring-abc-gold", isActive: true },
  ]);
  await User_Order.collection.insertMany([
    {
      orderNumber: "DJ-LIT-1",
      grandTotal: 100,
      order_status: "PLACED",
      payment_status: "COMPLETE",
      createdAt: new Date(),
      items: [],
      shippingAddress: { name: "Ann a.c", phone: "9000000001" },
    },
    {
      orderNumber: "DJ-ABC-2",
      grandTotal: 200,
      order_status: "PLACED",
      payment_status: "COMPLETE",
      createdAt: new Date(),
      items: [],
      shippingAddress: { name: "Bob abc", phone: "9000000002" },
    },
  ]);
  await User.create({
    name: "Ann a.c",
    email: "ann-literal@regex.test",
    phoneNumber: 9100000001,
    password: "x",
  });
  await User.create({
    name: "Anne abc",
    email: "anne-other@regex.test",
    phoneNumber: 9100000002,
    password: "x",
  });
});

describe("product search", () => {
  it("GET /product/search/query treats a.c as literal text", async () => {
    const res = await request(app).get("/product/search/query").query({ query: "a.c" });
    expect(res.status).toBe(200);
    const titles = res.body.data.map((p) => p.productTitle);
    expect(titles).toEqual(["Ring a.c Gold"]);
  });

  it("GET /product/searchproduct treats a.c as literal text", async () => {
    const res = await request(app).get("/product/searchproduct").query({ query: "a.c" });
    expect(res.status).toBe(200);
    const titles = res.body.data.map((p) => p.productTitle);
    expect(titles).toEqual(["Ring a.c Gold"]);
  });

  it("GET /product/search/query returns only title matches, not all products", async () => {
    const res = await request(app).get("/product/search/query").query({ query: "abc" });
    expect(res.status).toBe(200);
    expect(res.body.data.map((p) => p.productTitle)).toEqual(["Ring abc Gold"]);
  });

  it("GET /product/searchproduct matches by skuNo", async () => {
    const res = await request(app).get("/product/searchproduct").query({ query: "RNG-ABC-2" });
    expect(res.status).toBe(200);
    expect(res.body.data.map((p) => p.productTitle)).toEqual(["Ring abc Gold"]);
  });

  // No fixture title contains "(" or "[", so a literal match must return nothing.
  it.each(["(", "["])("GET /product/search/query with %s returns no matches", async (q) => {
    const res = await request(app).get("/product/search/query").query({ query: q });
    expect(res.status).toBe(200);
    expect(res.body.data.map((p) => p.productTitle)).toEqual([]);
  });

  it.each(["(", "["])("GET /product/searchproduct with %s returns no matches", async (q) => {
    const res = await request(app).get("/product/searchproduct").query({ query: q });
    expect(res.status).toBe(200);
    expect(res.body.data.map((p) => p.productTitle)).toEqual([]);
  });
});

describe("order search (admin)", () => {
  it("GET /admin/order/all treats a.c as literal text", async () => {
    const res = await request(app)
      .get("/admin/order/all")
      .query({ search: "a.c" })
      .set("Authorization", auth);
    expect(res.status).toBe(200);
    const body = JSON.stringify(res.body);
    expect(body).toContain("DJ-LIT-1");
    expect(body).not.toContain("DJ-ABC-2");
  });

  it.each(["(", "["])("GET /admin/order/all with %s does not 500", async (q) => {
    const res = await request(app)
      .get("/admin/order/all")
      .query({ search: q })
      .set("Authorization", auth);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data) || Array.isArray(res.body.data?.data) || Array.isArray(res.body.data?.users)).toBe(true);
  });
});

describe("user search (admin)", () => {
  it("GET /admin/user/all treats a.c as literal text", async () => {
    const res = await request(app)
      .get("/admin/user/all")
      .query({ search: "a.c" })
      .set("Authorization", auth);
    expect(res.status).toBe(200);
    const body = JSON.stringify(res.body);
    expect(body).toContain("ann-literal@regex.test");
    expect(body).not.toContain("anne-other@regex.test");
  });

  it.each(["(", "["])("GET /admin/user/all with %s does not 500", async (q) => {
    const res = await request(app)
      .get("/admin/user/all")
      .query({ search: q })
      .set("Authorization", auth);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data) || Array.isArray(res.body.data?.data) || Array.isArray(res.body.data?.users)).toBe(true);
  });
});
