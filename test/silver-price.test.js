const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

// Stubs go in before any app require: no .env, no network, no database.
require("dotenv").config = () => ({});
delete process.env.MONGO_URI;
delete process.env.SILVER_API_URL;
process.env.SILVER_API_KEY = "test-silver";
process.env.REDIS_ENABLED = "false";

const axios = require("axios");
const mongoose = require("mongoose");
const cron = require("node-cron");

let rows, dbDown, providerDown, calls, saves, deactivations, productSaves;

axios.get = async () => {
  calls++;
  if (providerDown) throw Object.assign(new Error("provider down"), { config: { params: { api_key: "test-silver" } } });
  return { data: { success: true, rates: { INRXAG: 3110.35 } } };
};

const SilverPrice = require("../models/silver-price.model");
SilverPrice.findOne = (filter = {}) => ({
  sort: async () => {
    if (dbDown) throw new Error("db down");
    return (
      rows
        .filter((row) => Object.entries(filter).every(([k, v]) => (v?.$ne ? row[k] !== v.$ne : row[k] === v)))
        .sort((a, b) => b.lastUpdated - a.lastUpdated)[0] || null
    );
  },
});
SilverPrice.prototype.save = async function () {
  saves++;
  return this;
};
SilverPrice.updateMany = async () => void deactivations++;

// bulk-upload imports the product model as a constructor, which it is not (separate bug).
function FakeProduct() {
  this.save = async () => ({ _id: ++productSaves });
}
FakeProduct.findOne = async () => null;
const productModel = require.resolve("../models/product.model");
const realProductModel = require(productModel);
require.cache[productModel].exports = FakeProduct;
require("../models/product_category.model").findOne = async () => ({ _id: new mongoose.Types.ObjectId() });
const bulkUpload = require("../controllers/bulk-upload.controller");
require.cache[productModel].exports = realProductModel;

const service = require("../services/silver-price.service");

const HOUR = 60 * 60 * 1000;
const price = (ageHours, extra = {}) => ({
  pricePerGram: 95,
  source: "metalpriceapi",
  isActive: true,
  lastUpdated: new Date(Date.now() - ageHours * HOUR),
  ...extra,
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

beforeEach(() => {
  rows = [];
  dbDown = false;
  providerDown = true;
  calls = saves = deactivations = productSaves = 0;
  service.retryAfter = 0;
});

const call = (handler, req = {}) =>
  new Promise((resolve, reject) => {
    const res = {
      code: 200,
      status(code) { this.code = code; return this; },
      json(body) { resolve({ code: this.code, body }); },
    };
    handler(req, res, reject);
  });

test("provider fails: the last stored price is returned and nothing is saved", async () => {
  const stored = price(30);
  rows = [stored];
  assert.strictEqual(await service.getCurrentSilverPrice(), stored);
  assert.strictEqual(saves + deactivations, 0);
});

test("provider fails and nothing is stored: pricing fails", async () => {
  await assert.rejects(service.calculateDynamicPrice(10), /unavailable/);
  assert.strictEqual(saves + deactivations, 0);
});

test("a previously saved built-in price is never served", async () => {
  rows = [price(1, { pricePerGram: 80, source: "default" })];
  await assert.rejects(service.getCurrentSilverPrice(), /unavailable/);
  const real = price(50);
  rows.push(real);
  service.retryAfter = 0;
  assert.strictEqual(await service.getCurrentSilverPrice(), real);
});

test("database error: pricing fails", async () => {
  dbDown = true;
  await assert.rejects(service.calculateDynamicPrice(10), /db down/);
});

test("after a failed fetch the provider is left alone for 5 minutes", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  rows = [price(30)];
  await service.getCurrentSilverPrice();
  await service.getCurrentSilverPrice();
  assert.strictEqual(calls, 1);
  vi.advanceTimersByTime(5 * 60 * 1000 + 1);
  providerDown = false;
  assert.strictEqual((await service.getCurrentSilverPrice()).pricePerGram, 100);
  assert.strictEqual(calls, 2);
  assert.strictEqual(saves, 1);
});

test("force update reports failure, saves nothing and does not log the API key", async () => {
  rows = [price(30)];
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const res = await call(require("../controllers/pricing.controller").forceUpdateSilverPrice);
  assert.strictEqual(res.code, 500);
  assert.strictEqual(saves, 0);
  assert.ok(!require("util").inspect(log.mock.calls, { depth: 9 }).includes("test-silver"));
});

test("update route reports failure, saves nothing and does not log the API key", async () => {
  rows = [price(30)];
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  require("../models/admin.model");
  require("../models/user.model");
  const [layer] = require("../routes/silver-price.routes").stack;
  const res = await call(layer.route.stack.at(-1).handle);
  assert.strictEqual(res.code, 500);
  assert.strictEqual(saves, 0);
  assert.ok(!require("util").inspect(log.mock.calls, { depth: 9 }).includes("test-silver"));
});

test("scheduled jobs save nothing on failure and do not throw", async () => {
  rows = [price(30)];
  const jobs = [];
  vi.spyOn(cron, "schedule").mockImplementation((when, job) => jobs.push(job));
  vi.spyOn(global, "setInterval").mockImplementation((job) => jobs.push(job));
  require("../utility/silver-price-cron");
  service.startAutomaticUpdates();
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const logs = vi.spyOn(console, "log").mockImplementation(() => {});
  for (const job of jobs) await job();
  assert.strictEqual(jobs.length, 2);
  assert.strictEqual(saves, 0);
  assert.ok(errors.mock.calls.length >= 2);
  assert.ok(!logs.mock.calls.some((c) => /success/i.test(c[0])));
});

test("bulk upload: a row that cannot be priced fails instead of being saved at 0", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bulk-")), "p.csv");
  fs.writeFileSync(file, "productTitle,skuNo,silverWeight,category\nRing,R1,10,Rings\n");
  const res = await call(bulkUpload.bulkUploadProducts, { file: { path: file, originalname: "p.csv" } });
  assert.strictEqual(res.body.data.results.failed, 1);
  assert.match(res.body.data.results.errors[0].errors[0], /unavailable/);
  assert.strictEqual(productSaves, 0);
});

test("bulk price update reports failure when there is no price", async () => {
  require("../models/admin.model");
  realProductModel.Product.find = async () => [{ _id: 1, silverWeight: 10 }];
  vi.spyOn(console, "error").mockImplementation(() => {});
  const res = await call(require("../controllers/product.controller").bulkUpdatePricing);
  assert.strictEqual(res.code, 500);
});
