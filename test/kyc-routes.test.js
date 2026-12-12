/**
 * KYC admin read routes: /api/admin/kyc/expiring and /api/admin/kyc/access-logs.
 *
 * Regression: GET /api/admin/kyc/:id was registered first, so "expiring" and
 * "access-logs" were treated as document ids and failed with a CastError (500).
 * Also covers the withinDays / limit / customerId query params the admin UI sends.
 */

process.env.JWT_SECRET_ADMIN = process.env.JWT_SECRET_ADMIN || "kyc-routes-test-admin-secret";

const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryServer } = require("mongodb-memory-server");

// Models the auth middleware depends on must be registered before the routes load.
require("../models/admin.model");
require("../models/role.model");
require("../models/user.model");
require("../models/retention-policy.model");
const { KycDocument } = require("../models/kyc-document.model");
const { KycAccessLog } = require("../models/kyc-access-log.model");
const kycRoutes = require("../routes/kyc.routes");

const Admin = mongoose.model("Admin");
const Role = mongoose.model("Role");
const DAY = 86400000;
const ENC = { keyId: "test", iv: "aXY=", tag: "dGFn", ciphertext: "Y2lwaGVy" };

let mongod;
let app;
let auth;
let customerA;
let customerB;
let nearDoc;
let midDoc;
let farDoc;

async function makeDoc(customer, retainDays) {
  return KycDocument.create({
    customer,
    purpose: "REGULATORY",
    documentType: "PAN",
    documentNumberEnc: ENC,
    documentHash: new mongoose.Types.ObjectId().toString(),
    maskedNumber: "XXXX XXXX 1234",
    retention: { retainUntil: new Date(Date.now() + retainDays * DAY) },
  });
}

const idsOf = (res) => res.body.data.map((d) => String(d._id));

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  app = express();
  app.use(express.json());
  app.use(kycRoutes);

  const role = await Role.create({
    name: "KYC reviewer",
    permissions: [{ key: "customers.kyc_view" }, { key: "audit.view" }],
    isActive: true,
  });
  const admin = await Admin.create({ name: "Reviewer", email: "kyc-reviewer@routes.test", password: "x", role: role._id, isSuperAdmin: false });
  const token = jwt.sign({ _id: String(admin._id), tokenVersion: admin.tokenVersion, purpose: "admin" }, process.env.JWT_SECRET_ADMIN, { expiresIn: "5m" });
  auth = `Bearer ${token}`;
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

beforeEach(async () => {
  await Promise.all([KycDocument.deleteMany({}), KycAccessLog.deleteMany({})]);
  customerA = new mongoose.Types.ObjectId();
  customerB = new mongoose.Types.ObjectId();
  nearDoc = await makeDoc(customerA, 10);
  midDoc = await makeDoc(customerA, 60);
  farDoc = await makeDoc(customerB, 400);
});

describe("GET /api/admin/kyc/expiring", () => {
  it("returns 200 (not 500) for a permitted admin with the default 30-day window", async () => {
    const res = await request(app).get("/api/admin/kyc/expiring").set("Authorization", auth);
    expect(res.status).toBe(200);
    expect(idsOf(res)).toEqual([String(nearDoc._id)]);
  });

  it("honours withinDays", async () => {
    const res = await request(app).get("/api/admin/kyc/expiring?withinDays=90").set("Authorization", auth);
    expect(res.status).toBe(200);
    expect(idsOf(res)).toEqual([String(nearDoc._id), String(midDoc._id)]);
  });

  it("clamps withinDays to 3650 and rejects non-integer values with 400", async () => {
    const wide = await request(app).get("/api/admin/kyc/expiring?withinDays=99999").set("Authorization", auth);
    expect(idsOf(wide)).toContain(String(farDoc._id));

    const bad = await request(app).get("/api/admin/kyc/expiring?withinDays=abc").set("Authorization", auth);
    expect(bad.status).toBe(400);
  });

  it("honours limit", async () => {
    const res = await request(app).get("/api/admin/kyc/expiring?withinDays=3650&limit=2").set("Authorization", auth);
    expect(res.status).toBe(200);
    expect(idsOf(res)).toHaveLength(2);
  });
});

describe("GET /api/admin/kyc/access-logs", () => {
  beforeEach(async () => {
    await KycAccessLog.create([
      { kycDocument: nearDoc._id, customer: customerA, action: "VIEW", purpose: "KYC_DETAIL" },
      { kycDocument: midDoc._id, customer: customerA, action: "VIEW", purpose: "KYC_DETAIL" },
      { kycDocument: farDoc._id, customer: customerB, action: "REVEAL", purpose: "AUTHORIZED_REVIEW" },
    ]);
  });

  it("returns 200 (not 500) for a permitted admin", async () => {
    const res = await request(app).get("/api/admin/kyc/access-logs").set("Authorization", auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(3);
  });

  it("filters by customerId", async () => {
    const res = await request(app).get(`/api/admin/kyc/access-logs?customerId=${customerA}`).set("Authorization", auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.data.every((log) => log.customer === String(customerA))).toBe(true);
  });

  it("rejects an invalid customerId with 400", async () => {
    const res = await request(app).get("/api/admin/kyc/access-logs?customerId=not-an-id").set("Authorization", auth);
    expect(res.status).toBe(400);
  });

  it("applies limit", async () => {
    const res = await request(app).get("/api/admin/kyc/access-logs?limit=1").set("Authorization", auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
  });
});
