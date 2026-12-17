/**
 * Per-IP limiter must not throttle authenticated admin SPA traffic (those are
 * budgeted per admin by adminUserLimiter), but the unauthenticated admin
 * sign-in endpoints must stay limited.
 */

const express = require("express");
const mongoose = require("mongoose");
const request = require("supertest");
const { MongoMemoryServer } = require("mongodb-memory-server");
const { SystemSetting } = require("../models/system-setting.model");
const { apiLimiter, resetRateLimiters } = require("../middlewares/rateLimiter");

const PER_IP_LIMIT = 2;
let mongod;
let app;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri(), { dbName: "rate-limiter-admin-skip" });
  app = express();
  app.use(apiLimiter);
  app.use((req, res) => res.json({ ok: true }));
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

beforeEach(async () => {
  await SystemSetting.deleteMany({});
  await SystemSetting.create({
    key: "security.rateLimit.perIpPerMinute",
    value: PER_IP_LIMIT,
  });
  resetRateLimiters();
});

describe("apiLimiter admin path handling", () => {
  it("does not throttle authenticated admin routes past the per-IP limit", async () => {
    for (let i = 0; i < PER_IP_LIMIT + 3; i += 1) {
      expect((await request(app).get("/admin/me")).status).toBe(200);
      expect((await request(app).get("/api/admin/me")).status).toBe(200);
    }
  });

  it.each([
    "/admin/signin",
    "/api/admin/signin",
    "/api/admin/auth/totp/verify",
    "/ADMIN/SIGNIN/",
  ])("still throttles unauthenticated sign-in path %s", async (path) => {
    resetRateLimiters();
    for (let i = 0; i < PER_IP_LIMIT; i += 1) {
      expect((await request(app).post(path)).status).toBe(200);
    }
    expect((await request(app).post(path)).status).toBe(429);
  });
});
