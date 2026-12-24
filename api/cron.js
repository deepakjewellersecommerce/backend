const mongoose = require("mongoose");
const { fetchMCXPrices } = require("../jobs/fetch-mcx-prices");
const silverPriceService = require("../services/silver-price.service");

module.exports = async (req, res) => {
  // Security check: Only allow Vercel's internal cron to trigger this
  // requires CRON_SECRET to be set in Vercel environment variables
  if (!process.env.CRON_SECRET || req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const results = {};

  try {
    console.log("[CRON] Starting daily price updates...");

    // This function does not load index.js, so it has to connect itself.
    if (mongoose.connection.readyState !== 1) {
      await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 5000 });
    }

    // 1. Fetch MCX Prices
    try {
      await fetchMCXPrices({ throwOnError: true });
      results.mcx = "Success";
    } catch (err) {
      console.error("[CRON] MCX update failed:", err.message);
      results.mcx = `Failed: ${err.message}`;
    }

    // 2. Fetch Silver Prices
    try {
      const priceData = await silverPriceService.fetchFromApi();
      await silverPriceService.saveSilverPrice(priceData);
      results.silver = "Success";
    } catch (err) {
      console.error("[CRON] Silver update failed:", err.message);
      results.silver = `Failed: ${err.message}`;
    }

    const failed = Object.values(results).some((result) => result !== "Success");
    return res.status(failed ? 500 : 200).json({
      message: "Cron job executed",
      timestamp: new Date().toISOString(),
      results
    });
  } catch (error) {
    console.error("[CRON] Global failure:", error.message);
    return res.status(500).json({ error: error.message });
  }
};
