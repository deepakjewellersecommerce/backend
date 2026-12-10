const mongoose=require('mongoose');
const schema=new mongoose.Schema({invoice:{type:mongoose.Schema.Types.ObjectId,ref:'TaxInvoice',required:true,index:true},kind:{type:String,enum:['EINVOICE','EWAY','CANCEL'],required:true},idempotencyKey:{type:String,unique:true,required:true},status:{type:String,enum:['PENDING','SUCCEEDED','FAILED'],default:'PENDING'},attempts:{type:Number,default:0},lastError:String,responsePayload:mongoose.Schema.Types.Mixed},{timestamps:true});
module.exports=mongoose.models.EInvoiceSubmission||mongoose.model('EInvoiceSubmission',schema);
