const { test, beforeEach } = require("node:test");
const assert = require("node:assert");

// Stubs go in before any app require: no .env, no network, no database.
require("dotenv").config = () => ({});
delete process.env.MONGO_URI;
delete process.env.SILVER_API_URL;
process.env.SILVER_API_KEY = "test-silver"; // the silver service reads it when loaded

const axios = require("axios");
const mongoose = require("mongoose");

let metals, silver, connects, saves, lookups, deactivations;
let groups, silverConfig, silverDocId, events;
// Shape of metals.dev /v1/latest: `metals` at the top level. gold/silver are the international rates.
const RATES = { gold: 8000, silver: 100, mcx_gold: 7000, mcx_silver: 90, platinum: 3000 };

axios.get = async (url, config) => {
  if (!url.includes("metals.dev")) silverConfig = config;
  const reply = url.includes("metals.dev") ? metals : silver;
  if (reply instanceof Error) throw reply;
  return { data: reply };
};
mongoose.connect = async (uri, options) => void connects.push(options);

const MetalGroup = require("../models/metal-group.model");
const Material = require("../models/material.model");
const SilverPrice = require("../models/silver-price.model");

MetalGroup.findOne = async ({ apiKey }) => {
  lookups.push(apiKey);
  if (groups[apiKey] === null) return null;
  return {
    isAutoUpdate: groups[apiKey] !== false,
    mcxPrice: 1,
    basePrice: 1,
    updateMCXPrice(price) { this.mcxPrice = price; },
    async save() { saves.push([apiKey, this.mcxPrice]); },
  };
};
Material.recalculatePricesForMetalGroup = async () => [];
SilverPrice.findOne = () => ({ sort: async () => null });
SilverPrice.updateMany = async (filter) => {
  deactivations++;
  events.push(["deactivate", filter]);
};
SilverPrice.prototype.save = async function () { saves.push(["silver", this.pricePerGram]); events.push(["save"]); silverDocId = this._id; return this; };

beforeEach(() => {
  metals = { status: "success", metals: { ...RATES } };
  groups = {};
  events = [];
  silverConfig = undefined;
  silver = { success: true, rates: { INRXAG: 3110.35 } };
  connects = [];
  saves = [];
  lookups = [];
  deactivations = 0;
  process.env.NODE_ENV = "production";
  process.env.CRON_SECRET = "s";
  process.env.METAL_PRICE_API_KEY = "test-metal";
});

async function run(authorization = "Bearer s") {
  const handler = require("../api/cron");
  const res = {
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
  };
  await handler({ headers: { authorization } }, res);
  return res;
}

test("api/cron loads", () => {
  assert.doesNotThrow(() => require("../api/cron"));
});

test("no CRON_SECRET: 'Bearer undefined' is refused in every environment", async () => {
  delete process.env.CRON_SECRET;
  for (const env of ["production", "development"]) {
    process.env.NODE_ENV = env;
    assert.strictEqual((await run("Bearer undefined")).code, 401, env);
  }
  assert.deepStrictEqual(saves, []);
});

test("no METAL_PRICE_API_KEY: 500 and no metal group is touched", async () => {
  delete process.env.METAL_PRICE_API_KEY;
  const res = await run();
  assert.strictEqual(res.code, 500);
  assert.match(res.body.results.mcx, /^Failed/);
  assert.deepStrictEqual(lookups, []);
});

test("silver API rejects: failure, nothing saved or deactivated", async () => {
  silver = new Error("provider down");
  const res = await run();
  assert.strictEqual(res.code, 500);
  assert.match(res.body.results.silver, /^Failed/);
  assert.strictEqual(saves.filter(([name]) => name === "silver").length, 0);
  assert.strictEqual(deactivations, 0);
});

test("silver price below zero is not saved", async () => {
  silver = { success: true, rates: { INRXAG: -5000 } };
  const res = await run();
  assert.match(res.body.results.silver, /^Failed/);
  assert.strictEqual(deactivations, 0);
});

test("a metal price of 0 or missing fails before any metal is saved", async () => {
  for (const bad of [{ mcx_gold: 0 }, { mcx_silver: undefined }, { platinum: undefined }]) {
    saves = [];
    metals.metals = { ...RATES, ...bad };
    const res = await run();
    assert.strictEqual(res.code, 500);
    assert.match(res.body.results.mcx, /^Failed/);
    assert.deepStrictEqual(saves.filter(([name]) => name !== "silver"), []);
  }
});

test("good provider data: connects, saves the MCX prices, 200", async () => {
  const res = await run();
  assert.strictEqual(res.code, 200);
  assert.deepStrictEqual(connects, [{ serverSelectionTimeoutMS: 5000 }]);
  assert.deepStrictEqual(saves, [["mcx_gold", 7000], ["mcx_silver", 90], ["mcx_platinum", 3000], ["silver", 100]]);
});

test("other callers: fetchMCXPrices does not throw, silver keeps its fallback", async () => {
  metals = silver = new Error("provider down");
  const { fetchMCXPrices } = require("../jobs/fetch-mcx-prices");
  await fetchMCXPrices(new Date()); // node-cron passes the tick time
  assert.deepStrictEqual(saves, []);
  const price = await require("../services/silver-price.service").fetchCurrentSilverPrice();
  assert.strictEqual(price.source, "default");
});

test("a missing metal group fails before any metal is saved", async () => {
  for (const missing of ["mcx_gold", "mcx_silver", "mcx_platinum"]) {
    saves = [];
    groups = { [missing]: null };
    const res = await run();
    assert.strictEqual(res.code, 500, missing);
    assert.match(res.body.results.mcx, /^Failed/);
    assert.deepStrictEqual(saves.filter(([name]) => name !== "silver"), [], missing);
  }
});

test("isAutoUpdate:false is a valid skip", async () => {
  groups = { mcx_silver: false };
  const res = await run();
  assert.strictEqual(res.code, 200);
  assert.deepStrictEqual(saves.map(([name]) => name), ["mcx_gold", "mcx_platinum", "silver"]);
});

test("non-throwing callers still update the groups that exist", async () => {
  groups = { mcx_gold: null };
  const { fetchMCXPrices } = require("../jobs/fetch-mcx-prices");
  await fetchMCXPrices();
  assert.deepStrictEqual(saves, [["mcx_silver", 90], ["mcx_platinum", 3000]]);
});

test("silver: saved first, then only older prices are deactivated", async () => {
  await run();
  assert.deepStrictEqual(events, [["save"], ["deactivate", { isActive: true, _id: { $lt: silverDocId } }]]);
});

test("silver: a failed save leaves the current price active", async (t) => {
  t.mock.method(SilverPrice.prototype, "save", async () => { throw new Error("db down"); });
  const res = await run();
  assert.match(res.body.results.silver, /^Failed/);
  assert.strictEqual(deactivations, 0);
});

test("silver request has a timeout", async () => {
  await run();
  assert.strictEqual(silverConfig.timeout, 15000);
});
