const cron=require("node-cron");const service=require("../services/audit-cycle.service");
async function runDailyAudit(){return service.create(null);}
function scheduleDailyAudit(){return cron.schedule("0 2 * * *",()=>runDailyAudit().catch(e=>console.error("daily audit failed",e.message)),{timezone:"Asia/Kolkata"});}
module.exports={runDailyAudit,scheduleDailyAudit};
