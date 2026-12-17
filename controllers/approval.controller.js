const catchAsync=require('../utility/catch-async'),{successRes}=require('../utility'),ApiError=require('../utility/ApiError'),svc=require('../services/approval.service');const Approval=require('../models/approval-request.model');const {InventoryNode}=require('../models/inventory-node.model');
// Raw approval states mapped to the vocabulary the admin transfers page groups by.
const UI_STATUS={PENDING_AUTHORIZER:'PENDING_AUTHORIZATION',PENDING_RECEIVER:'PENDING_RECEIPT',APPROVED:'COMPLETED',REJECTED:'CANCELLED',EXPIRED:'CANCELLED'};
const nodeRef=(map,id)=>(id&&map.get(String(id)))||null;
function rawStatusesFor(status){const raw=Object.keys(UI_STATUS).filter(k=>k===status||UI_STATUS[k]===status);if(!raw.length)throw new ApiError(400,'INVALID_STATUS');return raw;}
exports.list=catchAsync(async(req,res)=>{
  const filter={kind:'TRANSFER'};
  if(req.query.status)filter.status={$in:rawStatusesFor(String(req.query.status))};
  const page=Math.max(1,Number(req.query.page)||1),limit=Math.min(100,Math.max(1,Number(req.query.limit)||20));
  const [rows,total]=await Promise.all([Approval.find(filter).sort({createdAt:-1,_id:-1}).skip((page-1)*limit).limit(limit).lean(),Approval.countDocuments(filter)]);
  const ids=rows.flatMap(r=>[r.payload?.from,r.payload?.to]).filter(Boolean);
  const nodes=ids.length?await InventoryNode.find({_id:{$in:ids}}).select('name code boxNumber').lean():[];
  const byId=new Map(nodes.map(n=>[String(n._id),{_id:String(n._id),name:n.name,code:n.code,boxNumber:n.boxNumber}]));
  const transfers=rows.map(r=>{const p=r.payload||{};return{...r,status:UI_STATUS[r.status]||r.status,approvalStatus:r.status,fromNode:nodeRef(byId,p.from),toNode:nodeRef(byId,p.to),rfidCodes:p.rfidCodes||[],quantity:p.quantity,reference:p.reference??null,reason:p.reason||''};});
  successRes(res,{transfers,pagination:{total,page,limit,totalPages:Math.ceil(total/limit)}});
});
exports.authorize=catchAsync(async(req,res)=>successRes(res,{approval:await svc.authorize({id:req.params.id,actor:req.admin?._id,code:req.body.code,challengeId:req.body.challengeId})}));exports.receive=catchAsync(async(req,res)=>successRes(res,await svc.receive({id:req.params.id,actor:req.admin?._id,code:req.body.code})));exports.cancel=catchAsync(async(req,res)=>successRes(res,{approval:await svc.cancel({id:req.params.id,actor:req.admin?._id,reason:req.body.reason})}));
