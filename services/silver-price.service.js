const axios = require('axios');
const SilverPrice = require("../models/silver-price.model");

class SilverPriceService {
  constructor() {
    // Set your API URL and key here (see below for provider info)
    this.apiUrl = process.env.SILVER_API_URL || "https://api.metalpriceapi.com/v1/latest";
    this.apiKey = process.env.SILVER_API_KEY || "YOUR_API_KEY_HERE";
    this.updateInterval = 1000 * 60 * 60 * 24; // 24 hours
    this.retryCooldown = 1000 * 60 * 5; // after a failed fetch
    this.retryAfter = 0;
    
    // To set manually, leave apiUrl/apiKey blank and only use saveSilverPrice
  }

  // Fetch current silver price from external API. Throws on any failure.
  async fetchFromApi() {
    // Uses https://metalpriceapi.com/ (free tier available)
    // Sign up at https://metalpriceapi.com/ to get your API key
    // Set SILVER_API_URL and SILVER_API_KEY in your .env file
    if (!this.apiUrl || !this.apiKey || this.apiKey === "YOUR_API_KEY_HERE") {
      throw new Error("Silver price API URL or key not set. Set SILVER_API_URL and SILVER_API_KEY in your environment.");
    }
    // Use INR as base and XAG as currency for silver price in INR per troy ounce
    const response = await axios.get(this.apiUrl, {
      params: {
        api_key: this.apiKey,
        base: 'INR',
        currencies: 'XAG', // Silver symbol
      },
      timeout: 15000
    });

    // Log the response for debugging
    console.log('Silver price API response:', JSON.stringify(response.data, null, 2));

    if (response.data && response.data.success && response.data.rates) {
      let pricePerOunceINR;

      // Handle different response structures based on base currency
      if (response.data.rates.INRXAG) {
        // When base=INR, we get INRXAG which is INR per troy ounce
        pricePerOunceINR = response.data.rates.INRXAG;
      } else if (response.data.rates.XAG) {
        // Fallback: XAG rate (convert if needed)
        pricePerOunceINR = 1 / response.data.rates.XAG;
      } else {
        throw new Error("No silver rate found in API response");
      }

      // Convert from troy ounce to gram (1 troy ounce = 31.1035 grams)
      const pricePerGramINR = pricePerOunceINR / 31.1035;

      console.log(`Silver price calculation: ${pricePerOunceINR} INR/oz → ${pricePerGramINR} INR/gram`);

      if (!Number.isFinite(pricePerGramINR) || pricePerGramINR <= 0) {
        throw new Error("Invalid silver price from API");
      }

      return {
        pricePerGram: Math.round(pricePerGramINR * 100) / 100, // Round to 2 decimal places
        currency: 'INR',
        source: 'metalpriceapi'
      };
    }

    console.error('Invalid API response structure:', response.data);
    throw new Error("Invalid API response - missing rates.XAG");
  }

  // Save silver price to database
  async saveSilverPrice(priceData) {
    try {
      if (!priceData.pricePerGram) {
        throw new Error("pricePerGram is required to save silver price");
      }
      // Save new price first, so a failed save leaves the current one active
      const silverPrice = new SilverPrice({
        ...priceData,
        isActive: true,
        lastUpdated: new Date()
      });
      const saved = await silverPrice.save();
      // Older ones only, so two overlapping saves cannot deactivate each other
      await SilverPrice.updateMany(
        { isActive: true, _id: { $lt: saved._id } },
        { isActive: false }
      );
      return saved;
    } catch (error) {
      console.error("Error saving silver price:", error.message);
      throw error;
    }
  }

  // Stored price, refreshed when stale. If the provider fails, the stored price is returned
  // unsaved; with none stored, this throws. A made-up price is never returned or saved.
  async getCurrentSilverPrice() {
    try {
      // "default" rows are the old built-in 80, which used to be saved
      const stored = await SilverPrice.findOne({ source: { $ne: "default" } })
        .sort({ lastUpdated: -1 });

      if (stored && !this.isPriceStale(stored.lastUpdated)) return stored;

      if (Date.now() >= this.retryAfter) {
        let fresh;
        try {
          fresh = await this.fetchFromApi();
        } catch (error) {
          this.retryAfter = Date.now() + this.retryCooldown;
          // Never log the whole error: the request config holds the API key
          console.error("Error fetching silver price:", error.message);
          if (error.response) {
            console.error("API Response Status:", error.response.status);
            console.error("API Response Data:", error.response.data);
          }
        }
        if (fresh) return await this.saveSilverPrice(fresh);
      }

      if (stored) return stored;
      throw new Error("Silver price unavailable: no stored price and the provider failed");
    } catch (error) {
      console.error("Error getting current silver price:", error.message);
      throw error;
    }
  }

  // Check if price is stale (older than update interval)
  isPriceStale(lastUpdated) {
    const now = new Date();
    const timeDiff = now - new Date(lastUpdated);
    return timeDiff > this.updateInterval;
  }

  // Calculate dynamic price for a product
  calculateDynamicPrice(silverWeight, laborPercentage = 0, gst = 18) {
    return new Promise(async (resolve, reject) => {
      try {
        const silverPrice = await this.getCurrentSilverPrice();
        
        const silverCost = silverWeight * silverPrice.pricePerGram;
        const laborCost = (laborPercentage / 100) * silverCost;
        const subtotal = silverCost + laborCost;
        const gstAmount = (gst / 100) * subtotal;
        const finalPrice = subtotal + gstAmount;

        resolve({
          breakdown: {
            silverWeight: silverWeight,
            silverPricePerGram: silverPrice.pricePerGram,
            silverCost: Math.round(silverCost * 100) / 100,
            laborPercentage: laborPercentage,
            laborCost: Math.round(laborCost * 100) / 100,
            subtotal: Math.round(subtotal * 100) / 100,
            gstPercentage: gst,
            gstAmount: Math.round(gstAmount * 100) / 100,
            finalPrice: Math.round(finalPrice * 100) / 100
          },
          finalPrice: Math.round(finalPrice * 100) / 100,
          lastUpdated: silverPrice.lastUpdated
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  // Start automatic price updates
  startAutomaticUpdates() {
    setInterval(async () => {
      try {
        console.log("Updating silver prices automatically...");
        const newPriceData = await this.fetchFromApi();
        await this.saveSilverPrice(newPriceData);
        console.log("Silver price updated successfully");
      } catch (error) {
        console.error("Error in automatic price update:", error.message);
      }
    }, this.updateInterval);
  }
}

module.exports = new SilverPriceService();
