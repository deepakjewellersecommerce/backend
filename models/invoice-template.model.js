const mongoose=require('mongoose');
const schema=new mongoose.Schema({name:{type:String,required:true},branding:mongoose.Schema.Types.Mixed,layout:{type:String,enum:['A4','A5','THERMAL_80MM'],default:'A4'},terms:String,bankDetails:mongoose.Schema.Types.Mixed,jurisdiction:String,gstin:String,stateCode:String,isDefault:{type:Boolean,default:false},version:{type:Number,default:1}},{timestamps:true});
schema.index({isDefault:1});
module.exports=mongoose.models.InvoiceTemplate||mongoose.model('InvoiceTemplate',schema);
