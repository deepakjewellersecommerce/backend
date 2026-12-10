/**
 * Phase 4 — Pricing Configurator Controller
 *
 * Endpoints (FEATURE_PLAN.md §4.3.4):
 *   GET/PUT    /api/admin/pricing/config           pricing.view / pricing.edit_components
 *   GET/PUT    /api/admin/pricing/weight-bands     pricing.view / pricing.edit_weight_bands
 *   GET/PUT    /api/admin/pricing/rate-policy      pricing.view / pricing.edit_rates
 *   POST       /api/admin/pricing/preview          pricing.view
 *   POST       /api/admin/pricing/impact           pricing.view
 *   POST       /api/admin/pricing/confirm-defaults pricing.edit_components
 *   GET        /api/admin/pricing/freeze-history   pricing.view
 *   POST       /api/admin/pricing/freeze           pricing.freeze
 *   POST       /api/admin/pricing/unfreeze         pricing.freeze
 */

const mongoose = require("mongoose");
const catchAsync = require("../utility/catch-async");
const { successRes, internalServerError } = require("../utility");
const {
  resolvePricingConfig,
  validateWeightBands,
  computeSamplePrice,
  computeImpactPreview,
  appError
} = require("../services/pricing-configurator.service");
const SubcategoryPricing = require("../models/subcategory-pricing.model");
const Product = require("../models/product.model");
const ProductVariant = require("../models/product_varient");

/**
 * Send an error response honouring error.statusCode / error.code when present.
 */
function respondError(res, error) {
  if (error.statusCode) {
    return res.status(error.statusCode).json({
      status: "error",
      error: { code: error.code || "VALIDATION_ERROR", message: error.message }
    });
  }
  return internalServerError(res, error);
}

function scopeIdFromQuery(req) {
  return req.query.subcategoryId || req.query.productId || req.query.variantId;
}

/**
 * GET /api/admin/pricing/config — resolve pricing config by scope
 */
module.exports.getPricingConfig = catchAsync(async (req, res) => {
  const { variantId, productId, subcategoryId } = req.query;
  const result = await resolvePricingConfig({ variantId, productId, subcategoryId });
  successRes(res, {
    ...result,
    message: "Pricing config resolved"
  });
});

/**
 * PUT /api/admin/pricing/config — save pricing config for a scope
 */
module.exports.updatePricingConfig = catchAsync(async (req, res) => {
  const {
    subcategoryId,
    productId,
    variantId,
    pricingMode,
    ratePolicy,
    fixedMrp,
    weightBands,
    rounding,
    confirmedDefaults
  } = req.body;

  if (subcategoryId) {
    if (!mongoose.isValidObjectId(subcategoryId)) {
      throw appError(400, "VALIDATION_ERROR", "Invalid subcategoryId");
    }
    if (weightBands) {
      validateWeightBands(weightBands);
    }
    const updated = await SubcategoryPricing.findOneAndUpdate(
      { subcategoryId },
      {
        ...(pricingMode !== undefined && { pricingMode }),
        ...(ratePolicy !== undefined && { ratePolicy }),
        ...(fixedMrp !== undefined && { fixedMrp }),
        ...(weightBands !== undefined && { weightBands }),
        ...(rounding !== undefined && { rounding }),
        ...(confirmedDefaults !== undefined && { confirmedDefaults })
      },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );
    successRes(res, { config: updated, message: "Subcategory pricing config saved" });
    return;
  }

  if (productId) {
    if (!mongoose.isValidObjectId(productId)) {
      throw appError(400, "VALIDATION_ERROR", "Invalid productId");
    }
    if (weightBands) {
      validateWeightBands(weightBands);
    }
    const update = {};
    if (pricingMode !== undefined) update.pricingMode = pricingMode;
    if (ratePolicy !== undefined) update["pricingConfig.ratePolicy"] = ratePolicy;
    if (weightBands !== undefined) update["pricingConfig.weightBands"] = weightBands;
    const product = await Product.findByIdAndUpdate(productId, update, {
      new: true
    });
    if (!product) {
      throw appError(404, "NOT_FOUND", "Product not found");
    }
    successRes(res, { product: { id: product._id, pricingMode: product.pricingMode, pricingConfig: product.pricingConfig }, message: "Product pricing config saved" });
    return;
  }

  if (variantId) {
    if (!mongoose.isValidObjectId(variantId)) {
      throw appError(400, "VALIDATION_ERROR", "Invalid variantId");
    }
    if (weightBands) {
      validateWeightBands(weightBands);
    }
    const update = {};
    if (pricingMode !== undefined) update.pricingMode = pricingMode;
    if (ratePolicy !== undefined) update["pricingConfig.ratePolicy"] = ratePolicy;
    if (weightBands !== undefined) update["pricingConfig.weightBands"] = weightBands;
    const variant = await ProductVariant.findByIdAndUpdate(variantId, update, {
      new: true
    });
    if (!variant) {
      throw appError(404, "NOT_FOUND", "Variant not found");
    }
    successRes(res, { variant: { id: variant._id, pricingMode: variant.pricingMode, pricingConfig: variant.pricingConfig }, message: "Variant pricing config saved" });
    return;
  }

  throw appError(400, "VALIDATION_ERROR", "Provide subcategoryId, productId, or variantId");
});

/**
 * GET /api/admin/pricing/weight-bands — weight bands for a scope
 */
module.exports.getWeightBands = catchAsync(async (req, res) => {
  const { subcategoryId, productId, variantId } = req.query;
  const { config } = await resolvePricingConfig({
    variantId,
    productId,
    subcategoryId
  });
  successRes(res, {
    weightBands: config.weightBands || [],
    source: config.source,
    message: "Weight bands retrieved"
  });
});

/**
 * PUT /api/admin/pricing/weight-bands — save weight bands (validated)
 */
module.exports.updateWeightBands = catchAsync(async (req, res) => {
  const { subcategoryId, productId, variantId, weightBands } = req.body;
  if (!weightBands) {
    throw appError(400, "VALIDATION_ERROR", "weightBands is required");
  }
  validateWeightBands(weightBands);

  if (subcategoryId) {
    if (!mongoose.isValidObjectId(subcategoryId)) {
      throw appError(400, "VALIDATION_ERROR", "Invalid subcategoryId");
    }
    const updated = await SubcategoryPricing.findOneAndUpdate(
      { subcategoryId },
      { weightBands },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );
    successRes(res, { weightBands: updated.weightBands, message: "Weight bands saved" });
    return;
  }

  if (productId) {
    const product = await Product.findByIdAndUpdate(
      productId,
      { "pricingConfig.weightBands": weightBands },
      { new: true }
    );
    if (!product) throw appError(404, "NOT_FOUND", "Product not found");
    successRes(res, { weightBands: product.pricingConfig.weightBands, message: "Product weight bands saved" });
    return;
  }

  if (variantId) {
    const variant = await ProductVariant.findByIdAndUpdate(
      variantId,
      { "pricingConfig.weightBands": weightBands },
      { new: true }
    );
    if (!variant) throw appError(404, "NOT_FOUND", "Variant not found");
    successRes(res, { weightBands: variant.pricingConfig.weightBands, message: "Variant weight bands saved" });
    return;
  }

  throw appError(400, "VALIDATION_ERROR", "Provide subcategoryId, productId, or variantId");
});

/**
 * GET /api/admin/pricing/rate-policy — metal rate source policy for a scope
 */
module.exports.getRatePolicy = catchAsync(async (req, res) => {
  const { subcategoryId, productId, variantId } = req.query;
  const { config } = await resolvePricingConfig({
    variantId,
    productId,
    subcategoryId
  });
  successRes(res, {
    ratePolicy: config.ratePolicy || { source: "AUTO" },
    source: config.source,
    message: "Rate policy retrieved"
  });
});

/**
 * PUT /api/admin/pricing/rate-policy — save metal rate source / override
 */
module.exports.updateRatePolicy = catchAsync(async (req, res) => {
  const { subcategoryId, productId, variantId, ratePolicy } = req.body;
  if (!ratePolicy) {
    throw appError(400, "VALIDATION_ERROR", "ratePolicy is required");
  }

  if (subcategoryId) {
    const updated = await SubcategoryPricing.findOneAndUpdate(
      { subcategoryId },
      { ratePolicy },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );
    successRes(res, { ratePolicy: updated.ratePolicy, message: "Rate policy saved" });
    return;
  }

  if (productId) {
    const product = await Product.findByIdAndUpdate(
      productId,
      { "pricingConfig.ratePolicy": ratePolicy },
      { new: true }
    );
    if (!product) throw appError(404, "NOT_FOUND", "Product not found");
    successRes(res, { ratePolicy: product.pricingConfig.ratePolicy, message: "Product rate policy saved" });
    return;
  }

  if (variantId) {
    const variant = await ProductVariant.findByIdAndUpdate(
      variantId,
      { "pricingConfig.ratePolicy": ratePolicy },
      { new: true }
    );
    if (!variant) throw appError(404, "NOT_FOUND", "Variant not found");
    successRes(res, { ratePolicy: variant.pricingConfig.ratePolicy, message: "Variant rate policy saved" });
    return;
  }

  throw appError(400, "VALIDATION_ERROR", "Provide subcategoryId, productId, or variantId");
});

/**
 * POST /api/admin/pricing/preview — compute sample price across all 3 modes
 */
module.exports.previewPrice = catchAsync(async (req, res) => {
  const { netWeightGrams, metalRatePerGram, mode, config } = req.body;
  if (!netWeightGrams || !metalRatePerGram) {
    throw appError(400, "VALIDATION_ERROR", "netWeightGrams and metalRatePerGram are required");
  }
  if (!mode || !["SUBCATEGORY_DYNAMIC", "WEIGHT_BAND_SLAB", "STATIC_PRICE"].includes(mode)) {
    throw appError(400, "VALIDATION_ERROR", "Invalid mode");
  }
  const result = computeSamplePrice({ netWeightGrams, metalRatePerGram, mode, config });
  successRes(res, { result, message: "Sample price computed" });
});

/**
 * POST /api/admin/pricing/impact — affected product count + before/after sample
 */
module.exports.previewImpact = catchAsync(async (req, res) => {
  const { subcategoryId, netWeightGrams, metalRatePerGram, newConfig } = req.body;
  if (!subcategoryId) {
    throw appError(400, "VALIDATION_ERROR", "subcategoryId is required");
  }
  const result = await computeImpactPreview({
    subcategoryId,
    netWeightGrams,
    metalRatePerGram,
    newConfig
  });
  successRes(res, result);
});

/**
 * POST /api/admin/pricing/confirm-defaults — record confirmation of defaults
 */
module.exports.confirmDefaults = catchAsync(async (req, res) => {
  const { subcategoryId, confirmedBy } = req.body;
  if (!subcategoryId || !confirmedBy) {
    throw appError(400, "VALIDATION_ERROR", "subcategoryId and confirmedBy are required");
  }
  if (!mongoose.isValidObjectId(subcategoryId) || !mongoose.isValidObjectId(confirmedBy)) {
    throw appError(400, "VALIDATION_ERROR", "Invalid subcategoryId or confirmedBy");
  }

  const updated = await SubcategoryPricing.findOneAndUpdate(
    { subcategoryId },
    {
      $set: {
        "confirmedDefaults.makingCharges": true,
        "confirmedDefaults.wastage": true,
        "confirmedDefaults.gst": true,
        "confirmedDefaults.rateSource": true,
        "confirmedDefaults.weightBands": true,
        "confirmedDefaults.rounding": true,
        "confirmedDefaults.confirmedBy": confirmedBy,
        "confirmedDefaults.confirmedAt": new Date()
      }
    },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
  successRes(res, { confirmedDefaults: updated.confirmedDefaults, message: "Defaults confirmed" });
});

/**
 * GET /api/admin/pricing/freeze-history — existing freeze history
 */
module.exports.getFreezeHistory = catchAsync(async (req, res) => {
  const { subcategoryId } = req.query;
  if (!subcategoryId) {
    throw appError(400, "VALIDATION_ERROR", "subcategoryId is required");
  }
  const pricing = await SubcategoryPricing.findOne({ subcategoryId }).lean();
  successRes(res, {
    freezeHistory: (pricing && pricing.freezeHistory) || [],
    message: "Freeze history retrieved"
  });
});

/**
 * POST /api/admin/pricing/freeze — freeze a component
 */
module.exports.freezeComponent = catchAsync(async (req, res) => {
  const { subcategoryId, componentKey, frozenValue, metalRate, reason, adminId, adminName } =
    req.body;
  if (!subcategoryId || !componentKey || !reason) {
    throw appError(400, "VALIDATION_ERROR", "subcategoryId, componentKey and reason are required");
  }
  const pricing = await SubcategoryPricing.findOne({ subcategoryId });
  if (!pricing) {
    throw appError(404, "NOT_FOUND", "Pricing configuration not found");
  }
  await pricing.freezeComponent(
    componentKey,
    frozenValue,
    metalRate,
    reason,
    adminId,
    adminName
  );
  successRes(res, { message: `Component "${componentKey}" frozen` });
});

/**
 * POST /api/admin/pricing/unfreeze — unfreeze a component
 */
module.exports.unfreezeComponent = catchAsync(async (req, res) => {
  const { subcategoryId, componentKey, currentMetalRate, adminId, adminName } = req.body;
  if (!subcategoryId || !componentKey) {
    throw appError(400, "VALIDATION_ERROR", "subcategoryId and componentKey are required");
  }
  const pricing = await SubcategoryPricing.findOne({ subcategoryId });
  if (!pricing) {
    throw appError(404, "NOT_FOUND", "Pricing configuration not found");
  }
  await pricing.unfreezeComponent(componentKey, currentMetalRate, adminId, adminName);
  successRes(res, { message: `Component "${componentKey}" unfrozen` });
});
