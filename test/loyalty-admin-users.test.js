/**
 * Admin loyalty members list: GET /admin/loyalty/users.
 *
 * Regression: the admin UI always sends empty strings for the optional filters.
 * - minPoints="" and maxPoints="" built filter.totalPoints = {} -> Mongoose cast error (500).
 * - tier="all" was turned into a regex for a tier literally named "all" (no rows).
 */

process.env.JWT_SECRET_ADMIN = process.env.JWT_SECRET_ADMIN || "loyalty-admin-users-test-secret";

const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryServer } = require("mongodb-memory-server");

// Models the auth middleware and populate("user") depend on must be registered first.
require("../models/admin.model");
require("../models/role.model");
const { User } = require("../models/user.model");
const UserLoyalty = require("../models/user-loyalty.model");
const loyaltyRoutes = require("../routes/loyalty.routes");

const Admin = mongoose.model("Admin");

const UI_QUERY =
  "page=1&limit=10&sortBy=totalPoints&sortOrder=desc&search=&tier=all&minPoints=&maxPoints=&hasRedeemed=all";

let mongod;
let app;
let auth;

async function seedMember(label, totalPoints, tierName) {
  const user = await User.create({
    name: `Member ${label}`,
    email: `member-${label}@loyalty.test`,
    phoneNumber: 9000000000 + label.charCodeAt(0),
    password: "x",
  });
  return UserLoyalty.create({
    user: user._id,
    totalPoints,
    availablePoints: totalPoints,
    currentTier: { name: tierName, minPoints: 0 },
  });
}

const namesOf = (res) => res.body.data.loyaltyData.map((d) => d.user.name).sort();

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  app = express();
  app.use(express.json());
  app.use(loyaltyRoutes);

  const admin = await Admin.create({
    name: "Loyalty Admin",
    email: "loyalty-admin@loyalty.test",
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
  await Promise.all([User.deleteMany({}), UserLoyalty.deleteMany({})]);
  await seedMember("a", 30, "Bronze");
  await seedMember("b", 150, "Gold");
  await seedMember("c", 400, "Gold");
});

describe("GET /admin/loyalty/users", () => {
  it("returns 200 and all members for the exact UI query string", async () => {
    const res = await request(app).get(`/admin/loyalty/users?${UI_QUERY}`).set("Authorization", auth);

    expect(res.status).toBe(200);
    expect(res.body.data.loyaltyData).toHaveLength(3);
    expect(res.body.data.pagination.total).toBe(3);
  });

  it("filters by tier=gold", async () => {
    const res = await request(app)
      .get(`/admin/loyalty/users?${UI_QUERY.replace("tier=all", "tier=gold")}`)
      .set("Authorization", auth);

    expect(res.status).toBe(200);
    expect(namesOf(res)).toEqual(["Member b", "Member c"]);
  });

  it("filters by minPoints=100", async () => {
    const res = await request(app)
      .get(`/admin/loyalty/users?${UI_QUERY.replace("minPoints=", "minPoints=100")}`)
      .set("Authorization", auth);

    expect(res.status).toBe(200);
    expect(namesOf(res)).toEqual(["Member b", "Member c"]);
  });

  it("filters by maxPoints=50 with an empty minPoints", async () => {
    const res = await request(app)
      .get(`/admin/loyalty/users?${UI_QUERY.replace("maxPoints=", "maxPoints=50")}`)
      .set("Authorization", auth);

    expect(res.status).toBe(200);
    expect(namesOf(res)).toEqual(["Member a"]);
  });

  describe("regex metacharacters in user input are literal", () => {
    async function seedNamed(name, email, phoneNumber, tierName) {
      const user = await User.create({ name, email, phoneNumber, password: "x" });
      return UserLoyalty.create({
        user: user._id,
        totalPoints: 10,
        availablePoints: 10,
        currentTier: { name: tierName, minPoints: 0 },
      });
    }

    const withParam = (key, value) =>
      UI_QUERY.replace(`${key}=${key === "tier" ? "all" : ""}`, `${key}=${encodeURIComponent(value)}`);

    it("returns 200 with an empty list for an invalid-regex tier like Go(ld", async () => {
      const res = await request(app)
        .get(`/admin/loyalty/users?${withParam("tier", "Go(ld")}`)
        .set("Authorization", auth);

      expect(res.status).toBe(200);
      expect(res.body.data.loyaltyData).toEqual([]);
    });

    it("does not treat tier=.* as a wildcard matching every tier", async () => {
      const res = await request(app)
        .get(`/admin/loyalty/users?${withParam("tier", ".*")}`)
        .set("Authorization", auth);

      expect(res.status).toBe(200);
      expect(res.body.data.loyaltyData).toEqual([]);
    });

    it("matches search=a.c only against the literal text a.c", async () => {
      await seedNamed("a.c", "dot@loyalty.test", 9100000001, "Bronze");
      await seedNamed("abc", "nodot@loyalty.test", 9100000002, "Bronze");

      const res = await request(app)
        .get(`/admin/loyalty/users?${withParam("search", "a.c")}`)
        .set("Authorization", auth);

      expect(res.status).toBe(200);
      expect(namesOf(res)).toEqual(["a.c"]);
    });
  });
});
