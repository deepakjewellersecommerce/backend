const catchAsync=require("../utility/catch-async"); const {successRes}=require("../utility"); const service=require("../services/pouch.service");
exports.list=catchAsync(async(req,res)=>successRes(res,{pouches:await service.list(req.query)}));
exports.get=catchAsync(async(req,res)=>successRes(res,{pouch:await service.get(req.params.id)}));
exports.create=catchAsync(async(req,res)=>successRes(res,{pouch:await service.create(req.body,req.admin)},201));
exports.reweigh=catchAsync(async(req,res)=>successRes(res,await service.reweigh(req.params.id,req.body,req.admin)));
exports.split=catchAsync(async(req,res)=>successRes(res,await service.split(req.params.id,req.body,req.admin),201));
exports.merge=catchAsync(async(req,res)=>successRes(res,{pouch:await service.merge(req.params.id,req.body,req.admin)}));
