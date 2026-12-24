// Numbering must be safe while the unique indexes are still being built (first start on a database).
const mongoose=require('mongoose');const {MongoMemoryReplSet}=require('mongodb-memory-server');
const Seq=require('../models/document-sequence.model');
require('../models/system-setting.model');require('../models/tax-invoice.model');require('../models/invoice-template.model');require('../models/einvoice-submission.model');
const Policy=require('../models/gate-pass-policy.model').GatePassPolicy;require('../models/gate-pass.model');
const invoices=require('../services/tax-invoice.service');const gatepass=require('../services/gatepass.service');
let mongo,restore,buildIndexes;const held=new Promise(resolve=>{buildIndexes=resolve;});
beforeAll(async()=>{
  mongo=await MongoMemoryReplSet.create({replSet:{count:1}});
  // Hold the index build back until the first allocations are in flight.
  const col=Seq.collection,original=col.createIndex;
  col.createIndex=function(...args){held.then(()=>original.apply(this,args));};
  restore=()=>{delete col.createIndex;};
  await mongoose.connect(mongo.getUri(),{dbName:'document-sequence-test',bufferCommands:false}); // as index.js does
  await Promise.all(Array.from({length:20},()=>mongoose.connection.db.admin().ping()));
});
afterAll(async()=>{restore();await mongoose.disconnect();await mongo.stop();});

const date=new Date('2026-07-01');
const allocate=async(series,count=20)=>(await Promise.all(Array.from({length:count},()=>invoices.nextNumber({series,date})))).map(x=>Number(x.invoiceNumber.split('/').at(-1))).sort((a,b)=>a-b);
const oneTo=n=>Array.from({length:n},(_,i)=>i+1);

it('numbers invoices and gate passes 1..n on the very first allocations',async()=>{
  await Policy.create({flow:'REPAIR_RETURN',isConfigured:true,slaMinutes:60});
  setTimeout(buildIndexes,500);
  const [numbers,passes]=await Promise.all([
    // Several new series: a single batch can happen to run one upsert at a time.
    (async()=>{const out=[];for(let i=0;i<10;i++)out.push(await allocate(`CON${i}`));return out;})(),
    Promise.all(Array.from({length:10},()=>gatepass.issue({flow:'REPAIR_RETURN',items:[]},new mongoose.Types.ObjectId()))),
  ]);
  for(const series of numbers)expect(series).toEqual(oneTo(20));
  expect(passes.map(p=>Number(p.passNumber.split('/').at(-1))).sort((a,b)=>a-b)).toEqual(oneTo(10));
  expect(await Seq.countDocuments()).toBe(11);
});

it('stays gap-free for a new series once the index exists',async()=>{
  for(const series of ['A','B','C','D','E'])expect(await allocate(series)).toEqual(oneTo(20));
});

it('refuses to issue a number when duplicates stop the unique index from being built',async()=>{
  const Fresh=mongoose.createConnection(mongo.getUri(),{dbName:'document-sequence-duplicates'});
  await Fresh.asPromise();
  const row={docType:'TAX_INVOICE',series:'DUP',fiscalYear:'2026-27',branch:'MAIN',nextNumber:1};
  await Fresh.db.collection(Seq.collection.name).insertMany([{...row},{...row}]);
  const FreshSeq=Fresh.model('DocumentSequence',Seq.schema);
  await expect(FreshSeq.findOneAndUpdate({docType:'TAX_INVOICE',series:'DUP',fiscalYear:'2026-27',branch:'MAIN'},{$inc:{nextNumber:1}},{new:true,upsert:true})).rejects.toThrow(/duplicate key/);
  await Fresh.close();
});

it('cleanup script merges duplicates only when told to execute',async()=>{
  const {dedupe}=require('../scripts/dedupe-document-sequences');
  await Seq.collection.dropIndexes();await Seq.deleteMany({});
  const row={docType:'TAX_INVOICE',series:'DUP',fiscalYear:'2026-27',branch:'MAIN'};
  await Seq.collection.insertMany([{...row,nextNumber:3},{...row,nextNumber:7},{key:'RGP/2026-27',branch:'MAIN',nextNumber:2}]);
  expect((await dedupe()).duplicates).toHaveLength(1);
  expect(await Seq.countDocuments()).toBe(3);
  await dedupe({execute:true});
  expect((await Seq.find().sort({nextNumber:1}).lean()).map(r=>r.nextNumber)).toEqual([2,7]);
  expect(await allocate('DUP',1)).toEqual([8]);
});

it('cleanup script changes nothing when two gate-pass years collide',async()=>{
  const {dedupe}=require('../scripts/dedupe-document-sequences');
  await Seq.collection.dropIndexes();await Seq.deleteMany({});
  const row={key:'RGP/2026-27',branch:'MAIN'};
  await Seq.collection.insertMany([{...row,nextNumber:1},{...row,nextNumber:2},{key:'RGP/2027-28',branch:'MAIN',nextNumber:1}]);
  expect((await dedupe({execute:true})).conflicts).toHaveLength(1);
  expect(await Seq.countDocuments()).toBe(3);
});

it('recovers after a passing index-build error instead of failing until restart',async()=>{
  const Flaky=mongoose.createConnection(mongo.getUri(),{dbName:'document-sequence-flaky'});
  await Flaky.asPromise();
  const schema=Seq.schema.clone();
  const FlakySeq=Flaky.model('DocumentSequence',schema);
  await FlakySeq.init();delete FlakySeq.$init;
  const col=FlakySeq.collection;let failures=1;
  col.createIndex=function(...args){const done=args[args.length-1];if(failures-->0)return done(new Error('primary stepped down'));return Object.getPrototypeOf(this).createIndex.apply(this,args);};
  const next=()=>FlakySeq.findOneAndUpdate({docType:'TAX_INVOICE',series:'F',fiscalYear:'2026-27',branch:'MAIN'},{$inc:{nextNumber:1}},{new:true,upsert:true});
  await expect(next()).rejects.toThrow(/stepped down/);
  expect((await next()).nextNumber).toBe(1);
  delete col.createIndex;await Flaky.close();
});
