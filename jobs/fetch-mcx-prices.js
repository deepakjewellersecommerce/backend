/**
 * Cron Job: Fetch MCX Metal Prices
 * Runs once daily at 9:00 AM (09:00) to update metal group prices from MCX India API
 *
 * Cron Schedule: 0 9 * * * (Daily at 9 AM)
 * Timezone: Asia/Kolkata (IST)
 */

const cron = require("node-cron");
const axios = require("axios");
const MetalGroup = require("../models/metal-group.model");
const Material = require("../models/material.model");

/**
 * Fetch MCX prices and update metal groups + materials
 * This runs once per day and:
 * 1. Fetches latest MCX prices from API
 * 2. Updates metal group base prices
 * 3. Recalculates all material prices automatically
 * 4. Skips materials with price overrides
 */
const fetchMCXPrices = async ({ throwOnError = false } = {}) => {
  try {
    console.log("\n" + "═".repeat(60));
    console.log(`[${new Date().toISOString()}] Fetching MCX Metal Prices...`);
    console.log("═".repeat(60));

    // API Configuration
    const apiKey = process.env.METAL_PRICE_API_KEY;
    const apiUrl = `https://api.metals.dev/v1/latest?api_key=${apiKey}&currency=INR&unit=g`;

    if (!apiKey) {
      throw new Error("METAL_PRICE_API_KEY not configured");
    }

    const response = await axios.get(apiUrl, { timeout: 15000 });
    if (response.data?.status !== "success" || !response.data.metals) {
      throw new Error("Invalid API response format");
    }
    // MCX rates for gold and silver, as in services/metal-price.service.js
    const rates = response.data.metals;
    const metalPrices = { gold: rates.mcx_gold, silver: rates.mcx_silver, platinum: rates.platinum };

    // All three are checked before the first save, so a bad reply changes nothing.
    for (const metal of ["gold", "silver", "platinum"]) {
      if (!Number.isFinite(metalPrices[metal]) || metalPrices[metal] <= 0) {
        throw new Error(`Invalid ${metal} price from API`);
      }
    }
    console.log("✅ Successfully fetched prices from metals.dev");

    console.log("\n📊 Latest Prices (per gram, INR):");
    console.log("─".repeat(60));
    console.log(`  Gold:     ₹${metalPrices.gold.toFixed(2)}/g`);
    console.log(`  Silver:   ₹${metalPrices.silver.toFixed(2)}/g`);
    console.log(`  Platinum: ₹${metalPrices.platinum.toFixed(2)}/g`);
    console.log("─".repeat(60));

    const gold = await MetalGroup.findOne({ apiKey: "mcx_gold" });
    const silver = await MetalGroup.findOne({ apiKey: "mcx_silver" });
    const platinum = await MetalGroup.findOne({ apiKey: "mcx_platinum" });

    // The cron must not report success for a group that is not there. Checked before any save.
    if (throwOnError && !(gold && silver && platinum)) {
      throw new Error("Metal group missing: need mcx_gold, mcx_silver and mcx_platinum");
    }

    // Update Gold
    if (gold && gold.isAutoUpdate) {
      const oldPrice = gold.mcxPrice;
      gold.updateMCXPrice(metalPrices.gold);
      await gold.save();

      // Recalculate material prices
      const goldMaterials = await Material.recalculatePricesForMetalGroup(gold._id);
      console.log(`\n✅ Gold Updated:`);
      console.log(`   MCX Price: ₹${oldPrice.toFixed(2)} → ₹${gold.mcxPrice.toFixed(2)}/g`);
      console.log(`   Base Price: ₹${gold.basePrice.toFixed(2)}/g`);
      console.log(`   Affected Materials: ${goldMaterials.length}`);
    }

    // Update Silver
    if (silver && silver.isAutoUpdate) {
      const oldPrice = silver.mcxPrice;
      silver.updateMCXPrice(metalPrices.silver);
      await silver.save();

      // Recalculate material prices
      const silverMaterials = await Material.recalculatePricesForMetalGroup(silver._id);
      console.log(`\n✅ Silver Updated:`);
      console.log(`   MCX Price: ₹${oldPrice.toFixed(2)} → ₹${silver.mcxPrice.toFixed(2)}/g`);
      console.log(`   Base Price: ₹${silver.basePrice.toFixed(2)}/g`);
      console.log(`   Affected Materials: ${silverMaterials.length}`);
    }

    // Update Platinum
    if (platinum && platinum.isAutoUpdate) {
      const oldPrice = platinum.mcxPrice;
      platinum.updateMCXPrice(metalPrices.platinum);
      await platinum.save();

      // Recalculate material prices
      const platinumMaterials = await Material.recalculatePricesForMetalGroup(
        platinum._id
      );
      console.log(`\n✅ Platinum Updated:`);
      console.log(`   MCX Price: ₹${oldPrice.toFixed(2)} → ₹${platinum.mcxPrice.toFixed(2)}/g`);
      console.log(`   Base Price: ₹${platinum.basePrice.toFixed(2)}/g`);
      console.log(`   Affected Materials: ${platinumMaterials.length}`);
    }

    console.log("\n" + "═".repeat(60));
    console.log("✅ MCX Price Update Complete");
    console.log("═".repeat(60) + "\n");
  } catch (error) {
    console.error("\n" + "═".repeat(60));
    console.error("❌ Error fetching MCX prices:", error.message);
    console.error("═".repeat(60) + "\n");
    if (throwOnError) throw error;
  }
};

/**
 * Schedule the cron job
 * Runs daily at 9:00 AM (IST)
 * Cron format: minute hour day-of-month month day-of-week
 * 0      9    *              *     *
 */
const scheduleMCXPriceFetch = () => {
  console.log("📅 Scheduling MCX Price Fetch...");
  console.log("   Schedule: Daily at 9:00 AM IST (0 9 * * *)");
  console.log("   Timezone: Asia/Kolkata");
  console.log("   Status: ACTIVE\n");

  // Run at 9:00 AM every day
  cron.schedule("0 9 * * *", fetchMCXPrices, {
    timezone: "Asia/Kolkata"
  });

  // Optional: Run once on startup for testing (comment out in production)
  // fetchMCXPrices();

  console.log("✅ MCX Price Cron Job Scheduled\n");
};

module.exports = {
  scheduleMCXPriceFetch,
  fetchMCXPrices
};
