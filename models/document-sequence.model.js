const mongoose=require('mongoose');
const schema=new mongoose.Schema({
  key:{type:String,unique:true,sparse:true},
  docType:{type:String,enum:['TAX_INVOICE','CREDIT_NOTE','DEBIT_NOTE','GATE_PASS','AUDIT_REPORT']},
  series:{type:String},fiscalYear:{type:String},branch:{type:String,default:'MAIN'},
  prefix:{type:String,default:'INV'},nextNumber:{type:Number,default:0},padding:{type:Number,default:6}
},{timestamps:true});
schema.index({docType:1,series:1,fiscalYear:1,branch:1},{unique:true,sparse:true});
module.exports=mongoose.models.DocumentSequence||mongoose.model('DocumentSequence',schema);
