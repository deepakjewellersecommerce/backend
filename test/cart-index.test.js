const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const Cart = require("../models/cart.model");
const { dropIndex, COLLECTION } = require("../scripts/drop-cart-product-index");

const oid = () => new mongoose.Types.ObjectId();
let mongod;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Cart.init(); // indexes must exist before the first save
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

it("saves two empty carts", async () => {
  await Cart.create({ userId: oid(), products: [] });
  await Cart.create({ userId: oid(), products: [] });
});

it("lets two users hold the same product", async () => {
  const item = { productId: oid(), quantity: 1 };
  await Cart.create({ userId: oid(), products: [item] });
  await Cart.create({ userId: oid(), products: [item] });
});

it("the script drops only the old unique index, and only with execute", async () => {
  const db = mongoose.connection.useDb("old_db").db;
  const nothing = { found: null, dropped: false };
  expect(COLLECTION).toBe(Cart.collection.name);
  expect(await dropIndex(db, true)).toEqual(nothing); // no collection yet

  const carts = db.collection(COLLECTION);
  await carts.createIndex({ "products.productId": 1 }, { unique: true });
  await carts.createIndex({ userId: 1 }, { unique: true }); // another unique index must survive
  const names = async () => (await carts.indexes()).map((i) => i.name).sort();
  const before = await names();

  expect(await dropIndex(db, false)).toEqual({ found: "products.productId_1", dropped: false });
  expect(await names()).toEqual(before);

  expect(await dropIndex(db, true)).toEqual({ found: "products.productId_1", dropped: true });
  expect(await names()).toEqual(["_id_", "userId_1"]);
  await carts.insertMany([{ userId: 1, products: [] }, { userId: 2, products: [] }]);

  expect(await dropIndex(db, true)).toEqual(nothing); // second run
});
