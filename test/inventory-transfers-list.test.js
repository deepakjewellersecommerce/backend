/**
 * GET /api/admin/inventory/transfers — lists the TRANSFER approval documents
 * created by POST /api/admin/inventory/transfers, for the admin warehouse
 * transfers page. Boots the real inventory router against a throwaway
 * mongodb-memory-server replica set (same harness shape as phase2).
 */

const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryReplSet } = require("mongodb-memory-server");

require("../models/admin.model");
require("../models/role.model");
require("../models/user.model");
require("../models/inventory-node.model");
require("../models/approval-request.model");

const inventoryRoutes = require("../routes/inventory.routes");
const approvalService = require("../services/approval.service");
const { InventoryNode } = require("../models/inventory-node.model");
const Approval = require("../models/approval-request.model");

const Admin = mongoose.model("Admin");
const JWT_SECRET_ADMIN = process.env.JWT_SECRET_ADMIN || "phase0-test-admin-secret";
const TRANSFERS = "/api/admin/inventory/transfers";

let mongod;
let app;
let maker;
let authorizer;
let receiver;
let token;
let counter = 0;

function unique(prefix) {
  counter += 1;
  return `${prefix}-${Date.now()}-${counter}`;
}

function buildApp() {
  const testApp = express();
  testApp.use(express.json());
  testApp.use(inventoryRoutes);
  testApp.use((err, req, res, _next) => {
    const status = err.statusCode || 500;
    res.status(status).json({ status: "error", error: { code: status, message: err.message } });
  });
  return testApp;
}

function signFor(admin) {
  return jwt.sign(
    { _id: admin._id, role: "admin", tokenVersion: admin.tokenVersion },
    JWT_SECRET_ADMIN,
    { expiresIn: "1h" }
  );
}

async function makeAdmin(extra = {}) {
  return Admin.create({
    name: unique("Admin"),
    email: `${unique("admin")}@example.com`,
    password: "not-real",
    isActive: true,
    tokenVersion: 0,
    ...extra,
  });
}

async function makeNode(label) {
  return InventoryNode.create({
    role: "STORAGE",
    type: "BOX",
    name: label,
    code: unique("BOX").toUpperCase(),
    boxNumber: 1000 + counter,
    holdsStock: true,
  });
}

// Creates a transfer exactly the way POST /inventory/transfers does.
async function makeTransfer({ from, to, quantity = 2 }) {
  const { approval } = await approvalService.create({
    kind: "TRANSFER",
    maker: maker._id,
    authorizer: authorizer._id,
    receiver: receiver._id,
    payload: {
      type: "TRANSFER",
      from: from._id,
      to: to._id,
      product: new mongoose.Types.ObjectId(),
      quantity,
      rfidCodes: [],
      reference: "REF-1",
      reason: "restock",
    },
  });
  return approval;
}

async function backdate(approval, iso) {
  await Approval.collection.updateOne({ _id: approval._id }, { $set: { createdAt: new Date(iso) } });
}

beforeAll(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  await mongoose.connect(mongod.getUri(), { dbName: "inventory-transfers-list-test" });
  app = buildApp();
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

beforeEach(async () => {
  maker = await makeAdmin({ isSuperAdmin: true });
  authorizer = await makeAdmin({ isSuperAdmin: true });
  receiver = await makeAdmin({ isSuperAdmin: true });
  token = signFor(maker);
});

afterEach(async () => {
  await Promise.all([Admin.deleteMany({}), InventoryNode.deleteMany({}), Approval.deleteMany({})]);
});

describe("GET /api/admin/inventory/transfers", () => {
  it("rejects unauthenticated and permission-less callers", async () => {
    const outsider = await makeAdmin({ role: null, isSuperAdmin: false });

    const anon = await request(app).get(TRANSFERS);
    expect(anon.status).toBe(401);

    const forbidden = await request(app)
      .get(TRANSFERS)
      .set("Authorization", `Bearer ${signFor(outsider)}`);
    expect(forbidden.status).toBe(403);
  });

  it("returns newest-first transfers in the success envelope with UI-facing fields", async () => {
    const from = await makeNode("Source box");
    const to = await makeNode("Destination box");
    const older = await makeTransfer({ from, to, quantity: 1 });
    const newer = await makeTransfer({ from, to, quantity: 3 });
    await backdate(older, "2026-01-01T00:00:00Z");
    await backdate(newer, "2026-02-01T00:00:00Z");

    const res = await request(app).get(TRANSFERS).set("Authorization", `Bearer ${signFor(maker)}`);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("success");
    expect(res.body.data.transfers.map((t) => t._id)).toEqual([String(newer._id), String(older._id)]);

    const [first] = res.body.data.transfers;
    expect(first.status).toBe("PENDING_AUTHORIZATION");
    expect(first.approvalStatus).toBe("PENDING_AUTHORIZER");
    expect(first.fromNode).toMatchObject({ _id: String(from._id), name: "Source box" });
    expect(first.toNode).toMatchObject({ _id: String(to._id), name: "Destination box" });
    expect(first.quantity).toBe(3);
    expect(first.reference).toBe("REF-1");
    expect(first.reason).toBe("restock");
    expect(res.body.data.pagination).toEqual({ total: 2, page: 1, limit: 20, totalPages: 1 });
  });

  it("filters by UI status and rejects unknown status values", async () => {
    const from = await makeNode("A");
    const to = await makeNode("B");
    const pending = await makeTransfer({ from, to });
    const done = await makeTransfer({ from, to });
    await Approval.updateOne({ _id: done._id }, { $set: { status: "APPROVED" } });

    const completed = await request(app)
      .get(TRANSFERS)
      .query({ status: "COMPLETED" })
      .set("Authorization", `Bearer ${signFor(maker)}`);
    expect(completed.status).toBe(200);
    expect(completed.body.data.transfers.map((t) => t._id)).toEqual([String(done._id)]);

    const pendingOnly = await request(app)
      .get(TRANSFERS)
      .query({ status: "PENDING_AUTHORIZER" })
      .set("Authorization", `Bearer ${signFor(maker)}`);
    expect(pendingOnly.body.data.transfers.map((t) => t._id)).toEqual([String(pending._id)]);

    const bogus = await request(app)
      .get(TRANSFERS)
      .query({ status: "NOPE" })
      .set("Authorization", `Bearer ${signFor(maker)}`);
    expect(bogus.status).toBe(400);
  });

  it("paginates with default limit 20 and a hard cap of 100", async () => {
    const from = await makeNode("A");
    const to = await makeNode("B");
    for (let i = 0; i < 3; i += 1) await makeTransfer({ from, to });

    const page2 = await request(app)
      .get(TRANSFERS)
      .query({ page: 2, limit: 2 })
      .set("Authorization", `Bearer ${signFor(maker)}`);
    expect(page2.status).toBe(200);
    expect(page2.body.data.transfers).toHaveLength(1);
    expect(page2.body.data.pagination).toEqual({ total: 3, page: 2, limit: 2, totalPages: 2 });

    const capped = await request(app)
      .get(TRANSFERS)
      .query({ limit: 500 })
      .set("Authorization", `Bearer ${signFor(maker)}`);
    expect(capped.body.data.pagination.limit).toBe(100);

    const defaults = await request(app).get(TRANSFERS).set("Authorization", `Bearer ${signFor(maker)}`);
    expect(defaults.body.data.pagination.limit).toBe(20);
  });
});
