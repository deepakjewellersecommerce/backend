const Submission=require('../models/einvoice-submission.model');const service=require('../services/tax-invoice.service');
async function run(){const jobs=await Submission.find({status:'FAILED',kind:{$in:['EINVOICE','EWAY']}}).sort({updatedAt:1}).limit(100).lean();let retried=0,failed=0;for(const job of jobs){try{await service.submit(job.invoice,job.kind,job.idempotencyKey);retried++;}catch(_){failed++;}}return {found:jobs.length,retried,failed};}
module.exports={run};
