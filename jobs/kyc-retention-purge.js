const cron = require("node-cron");
const { purge } = require("../services/kyc.service");
function runKycPurge(options) { return purge(options); }
function scheduleKycPurge() {
  return cron.schedule("17 2 * * *", async () => {
    try { console.info("[kyc-purge]", await runKycPurge({ dryRun: false })); }
    catch (err) { console.error("[kyc-purge] failed:", err.message); }
  }, { timezone: "Asia/Kolkata" });
}
module.exports = { runKycPurge, scheduleKycPurge };
