const mongoose=require('mongoose');const {MongoMemoryReplSet}=require('mongodb-memory-server');
const Seq=require('../models/document-sequence.model');
require('../models/system-setting.model');require('../models/tax-invoice.model');require('../models/invoice-template.model');require('../models/einvoice-submission.model');
require('../models/inventory-node.model');require('../models/stock-balance.model');require('../models/stock-movement.model');
const Policy=require('../models/gate-pass-policy.model').GatePassPolicy;const GatePass=require('../models/gate-pass.model');
const invoices=require('../services/tax-invoice.service');const gatepass=require('../services/gatepass.service');
let mongo;
beforeAll(async()=>{mongo=await MongoMemoryReplSet.create({replSet:{count:1}});await mongoose.connect(mongo.getUri(),{dbName:'gatepass-numbering-test'});await Seq.init();await GatePass.init();});
afterAll(async()=>{await mongoose.disconnect();await mongo.stop();});
beforeEach(async()=>{for(const c of Object.values(mongoose.connection.collections))await c.deleteMany({});await Policy.create({flow:'REPAIR_RETURN',isConfigured:true,slaMinutes:60});});
afterEach(()=>{vi.useRealTimers();});

const at=iso=>{vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date(iso));};
const issue=type=>gatepass.issue({flow:'REPAIR_RETURN',type,items:[]},new mongoose.Types.ObjectId());
const number=async type=>(await issue(type)).passNumber;
const seedPasses=(...list)=>GatePass.create(list.map(([passNumber,type='RGP'])=>({passNumber,type,flow:'REPAIR_RETURN'})));

it('continues over 1 January and restarts on 1 April',async()=>{
  at('2026-12-15T06:00:00Z');expect(await number()).toBe('RGP/2026-27/0001');
  at('2027-01-01T06:00:00Z');expect(await number()).toBe('RGP/2026-27/0002');
  at('2027-04-01T06:00:00Z');expect(await number()).toBe('RGP/2027-28/0001');
});

it('numbers RGP and NRGP as separate series',async()=>{
  at('2026-12-15T06:00:00Z');
  expect(await number('RGP')).toBe('RGP/2026-27/0001');
  const pass=await issue('NRGP');
  expect([pass.passNumber,pass.type]).toEqual(['NRGP/2026-27/0001','NRGP']);
});

const legacy=async()=>{
  await Seq.collection.insertOne({key:'RGP/2026-27',branch:'MAIN',nextNumber:3});
  // Highest is 10000: as a string it sorts below 9999. Old NRGP passes carry the RGP prefix.
  await seedPasses(['RGP/2026-27/0002'],['RGP/2026-27/9999'],['RGP/2026-27/10000','NRGP'],['RGP/2025-26/20000'],['NRGP/2026-27/30000','NRGP']);
};

it('seeds a new counter from the highest existing pass number',async()=>{
  await legacy();at('2026-12-15T06:00:00Z');
  expect(await number()).toBe('RGP/2026-27/10001');
  expect(await number()).toBe('RGP/2026-27/10002');
});

it('gives unique numbers to concurrent first allocations over existing passes',async()=>{
  await legacy();at('2026-12-15T06:00:00Z');
  const numbers=await Promise.all(Array.from({length:10},()=>number()));
  expect(numbers.map(n=>Number(n.split('/')[2])).sort((a,b)=>a-b)).toEqual(Array.from({length:10},(_,i)=>10001+i));
});

it.each([['2027-03-31T17:30:00Z','2026-27'],['2027-03-31T19:00:00Z','2027-28']])('takes the fiscal year from the IST date at %s',async(iso,fy)=>{
  expect((await invoices.nextNumber({date:new Date(iso)})).fiscalYear).toBe(fy);
  expect(invoices.fiscalYear(new Date(iso))).toBe(fy);
  at(iso);expect(await number()).toBe(`RGP/${fy}/0001`);
});

it.each([['rgp'],['GST'],[{$ne:null}],[['RGP']]])('rejects type %j before allocating a number',async type=>{
  await expect(issue(type)).rejects.toMatchObject({statusCode:400});
  expect(await Seq.countDocuments()).toBe(0);
});
