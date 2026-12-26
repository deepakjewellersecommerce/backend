// The models may pull in modules that call dotenv; never let a real .env in.
require("dotenv").config = () => ({});

const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const Order = require("../models/order.model").User_Order;
const Seq = require("../models/document-sequence.model");

let mongod;
beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Order.init();
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

const at = (iso) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(iso));
};

beforeEach(async () => {
  await Promise.all([Order, Seq].map((m) => m.deleteMany({})));
  at("2026-12-15T06:00:00Z");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const create = (extra = {}) => Order.create({
  buyer: new mongoose.Types.ObjectId(),
  payment_mode: "COD",
  payment_status: "PENDING",
  ...extra,
});
const number = async () => (await create()).orderNumber;
// As the old code left them: no counter row knows about these.
const insert = (...numbers) =>
  Order.collection.insertMany(numbers.map((orderNumber) => ({ orderNumber })));

it("saves above the highest number after an earlier order was deleted", async () => {
  await insert("DJ202612000001", "DJ202612000002", "DJ202612000003");
  await Order.deleteOne({ orderNumber: "DJ202612000001" });
  expect(await number()).toBe("DJ202612000004");
});

it("does not reuse the number of a deleted order", async () => {
  await number();
  const last = await create();
  await last.deleteOne();
  expect(await number()).toBe("DJ202612000003");
});

it("gives 20 parallel saves distinct consecutive numbers", async () => {
  const numbers = await Promise.all(Array.from({ length: 20 }, number));
  expect(numbers.sort()).toEqual(
    Array.from({ length: 20 }, (_, i) => `DJ202612${String(i + 1).padStart(6, "0")}`)
  );
});

it("continues old orders from the highest, compared as numbers", async () => {
  // As a string 999999 sorts above 1000000.
  await insert("DJ202612000002", "DJ202612000007", "DJ202612999999", "DJ2026121000000", "DJ2026112000000");
  expect(await number()).toBe("DJ2026121000001");
  expect(await number()).toBe("DJ2026121000002");
});

it("ignores REVIEW and DJSEED numbers and keeps an explicit one", async () => {
  await insert("REVIEW-pay_900", "DJSEED-030", "DJ202612000004", "DJ202612-900");
  expect((await create({ orderNumber: "REVIEW-pay_1" })).orderNumber).toBe("REVIEW-pay_1");
  expect(await Seq.countDocuments()).toBe(0);
  expect(await number()).toBe("DJ202612000005");
  expect((await create({ orderNumber: "DJSEED-031" })).orderNumber).toBe("DJSEED-031");
  expect(await number()).toBe("DJ202612000006");
});

it("starts each month at 000001", async () => {
  expect(await number()).toBe("DJ202612000001");
  expect(await number()).toBe("DJ202612000002");
  at("2027-01-02T06:00:00Z");
  expect(await number()).toBe("DJ202701000001");
});

it("fails the save when no number can be allocated", async () => {
  vi.spyOn(Seq, "findOneAndUpdate").mockRejectedValue(new Error("counter down"));
  await expect(create()).rejects.toThrow("counter down");
  expect(await Order.countDocuments()).toBe(0);
});
