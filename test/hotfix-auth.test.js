/**
 * W0-1 hotfix: the five formerly anonymous write routes need an admin login,
 * anonymous admin signup does not exist, and a deleted admin's token is dead.
 */

process.env.REDIS_ENABLED = "false";
// Cloudinary.js calls dotenv at load; never let a real .env (live database) in.
require("dotenv").config = () => ({});

const express = require("express");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryServer } = require("mongodb-memory-server");

// Models the auth middleware and routes depend on must be registered first.
require("../models/admin.model");
require("../models/role.model");
require("../models/user.model");
require("../models/cart.model");
require("../models/site_trending_product.model");

const Admin = mongoose.model("Admin");
const ID = "64b000000000000000000001";

let mongod;
let app;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  app = express();
  app.use(cookieParser());
  app.use(express.json());
  app.use(require("../routes/auth.routes"));
  app.use(require("../routes/product_varient.routes"));
  app.use(require("../routes/site_trending_product.routes"));
  app.use("/api/product-sequence", require("../routes/product-sequence.routes"));
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

describe("hotfix: anonymous writes", () => {
  it.each([
    ["post", "/product-variant/add"],
    ["put", `/product-variant/update/${ID}`],
    ["delete", `/product-variant/delete/${ID}`],
    ["post", "/admin/trending_product/add"],
    ["post", "/api/product-sequence/increment"],
  ])("rejects anonymous %s %s", async (method, path) => {
    const res = await request(app)[method](path);
    expect(res.status).toBe(401);
  });

  // Removed, not guarded: it let anyone create an admin and receive an admin token.
  it("has no anonymous POST /admin/signup", async () => {
    const res = await request(app).post("/admin/signup");
    expect(res.status).toBe(404);
  });

  it("rejects a deleted admin's token", async () => {
    const admin = await Admin.create({ name: "Gone", email: "gone@hotfix.test", password: "x" });
    const token = jwt.sign({ _id: String(admin._id), tokenVersion: admin.tokenVersion, purpose: "admin" }, process.env.JWT_SECRET_ADMIN, { expiresIn: "5m" });
    const auth = `Bearer ${token}`;

    // Control: the token works while the admin exists.
    const before = await request(app).get("/admin/me").set("Authorization", auth);
    expect(before.status).toBe(200);

    await Admin.deleteOne({ _id: admin._id });
    const after = await request(app).delete(`/product-variant/delete/${ID}`).set("Authorization", auth);
    expect(after.status).toBe(401);
  });
});
