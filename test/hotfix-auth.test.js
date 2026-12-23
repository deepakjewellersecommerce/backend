const { test, before, after } = require("node:test");
const assert = require("node:assert");

process.env.JWT_SECRET_ADMIN = "t";
process.env.JWT_SECRET_USER = "t";
process.env.REDIS_ENABLED = "false";
// Cloudinary.js calls dotenv at load; never let a real .env (live database) in.
require("dotenv").config = () => ({});

require("../models/admin.model");
require("../models/user.model");
require("../models/cart.model");
require("../models/site_trending_product.model");

const express = require("express");
const cookieParser = require("cookie-parser");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");

const app = express();
app.use(cookieParser());
app.use(express.json());
app.use(require("../routes/auth.routes"));
app.use(require("../routes/product_varient.routes"));
app.use(require("../routes/site_trending_product.routes"));
app.use("/api/product-sequence", require("../routes/product-sequence.routes"));

const ID = "64b000000000000000000001";
let server;

before(() => new Promise((resolve) => (server = app.listen(0, resolve))));
after(() => {
  server.closeAllConnections();
  server.close();
});

const expect = async (method, path, status, headers) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method,
    headers,
    signal: AbortSignal.timeout(3000),
  });
  assert.strictEqual(res.status, status);
};

for (const [method, path] of [
  ["POST", "/product-variant/add"],
  ["PUT", `/product-variant/update/${ID}`],
  ["DELETE", `/product-variant/delete/${ID}`],
  ["POST", "/admin/trending_product/add"],
  ["POST", "/api/product-sequence/increment"],
]) {
  test(`anonymous ${method} ${path} is rejected`, () => expect(method, path, 401));
}

// Removed, not guarded: it let anyone create an admin and receive an admin token.
test("anonymous POST /admin/signup does not exist", () =>
  expect("POST", "/admin/signup", 404));

test("a deleted admin's token is rejected", async () => {
  mongoose.model("Admin").findById = () => ({ select: () => Promise.resolve(null) });
  const token = jwt.sign({ _id: ID }, "t");
  await expect("DELETE", `/product-variant/delete/${ID}`, 401, {
    Authorization: `Bearer ${token}`,
  });
});
