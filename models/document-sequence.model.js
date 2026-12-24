const mongoose=require('mongoose');
const schema=new mongoose.Schema({
  key:{type:String,unique:true,sparse:true},
  docType:{type:String,enum:['TAX_INVOICE','CREDIT_NOTE','DEBIT_NOTE','GATE_PASS','AUDIT_REPORT']},
  series:{type:String},fiscalYear:{type:String},branch:{type:String,default:'MAIN'},
  prefix:{type:String,default:'INV'},nextNumber:{type:Number,default:0},padding:{type:Number,default:6}
},{timestamps:true});
schema.index({docType:1,series:1,fiscalYear:1,branch:1},{unique:true,sparse:true});
// Counters are upserted: without the unique indexes, concurrent first allocations each insert a row and hand out the
// same number. Wait for the index build; if it fails (duplicates already present), allocation fails too.
// Mongoose caches a failed build, so drop it: one passing database error must not stop numbering until a restart.
schema.pre('findOneAndUpdate',async function(){try{await this.model.init();}catch(error){delete this.model.$init;throw error;}});
module.exports=mongoose.models.DocumentSequence||mongoose.model('DocumentSequence',schema);
