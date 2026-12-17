const mongoose = require("mongoose");
const SubcategoryPricing = require("../models/subcategory-pricing.model");
const Product = require("../models/product.model");
const ProductVariant = require("../models/product_varient");
const Subcategory = require("../models/subcategory.model");

/**
 * Phase 4 — Pricing Configurator Service
 *
 * Resolves pricing config by scope (Variant -> Product -> SubcategoryPricing
 * walking ancestorPath), validates weight bands, computes sample prices across
 * all three modes, and builds impact previews.
 */

function appError(statusCode, code, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

/**
 * Resolve the effective pricing config for a scope.
 * Resolution order: Variant -> Product -> SubcategoryPricing (walk ancestorPath).
 *
 * @param {Object} params
 * @param {string|ObjectId} [params.variantId]
 * @param {string|ObjectId} [params.productId]
 * @param {string|ObjectId} [params.subcategoryId]
 * @returns {Promise<{ config, source, scope, pricingMode }>}
 */
async function resolvePricingConfig({ variantId, productId, subcategoryId } = {}) {
  let config = null;
  let source = null;
  let scope = null;
  let pricingMode = null;

  // 1) Variant-level override
  if (variantId) {
    if (!mongoose.isValidObjectId(variantId)) {
      throw appError(400, "VALIDATION_ERROR", "Invalid variantId");
    }
    const variant = await ProductVariant.findById(variantId).lean();
    if (!variant) {
      throw appError(404, "NOT_FOUND", "Variant not found");
    }
    if (
      variant.pricingMode !== "SUBCATEGORY_DYNAMIC" &&
      variant.pricingConfig
    ) {
      config = variant.pricingConfig;
      source = "variant";
      scope = { kind: "variant", id: variant._id };
      pricingMode = variant.pricingMode;
    } else if (variant.productId) {
      productId = variant.productId;
    }
  }

  // 2) Product-level override
  if (!config && productId) {
    if (!mongoose.isValidObjectId(productId)) {
      throw appError(400, "VALIDATION_ERROR", "Invalid productId");
    }
    const product = await Product.findById(productId).lean();
    if (!product) {
      throw appError(404, "NOT_FOUND", "Product not found");
    }
    if (
      product.pricingMode !== "SUBCATEGORY_DYNAMIC" &&
      product.pricingConfig
    ) {
      config = product.pricingConfig;
      source = "product";
      scope = { kind: "product", id: product._id };
      pricingMode = product.pricingMode;
    }
    if (!subcategoryId) {
      subcategoryId = product.subcategoryId;
    }
  }

  // 3) SubcategoryPricing (walk ancestorPath from the given subcategory)
  if (!config && subcategoryId) {
    if (!mongoose.isValidObjectId(subcategoryId)) {
      throw appError(400, "VALIDATION_ERROR", "Invalid subcategoryId");
    }
    const subcategory = await Subcategory.findById(subcategoryId).lean();
    if (!subcategory) {
      throw appError(404, "NOT_FOUND", "Subcategory not found");
    }
    const ancestorIds = [subcategoryId, ...(subcategory.ancestorPath || [])];
    const pricing = await SubcategoryPricing.findOne({
      subcategoryId: { $in: ancestorIds }
    });
    if (pricing) {
      config = pricing.toObject ? pricing.toObject() : pricing;
      source = "subcategory";
      scope = { kind: "subcategory", id: pricing.subcategoryId };
      pricingMode = pricing.pricingMode || "SUBCATEGORY_DYNAMIC";
    } else {
      throw appError(
        404,
        "NOT_FOUND",
        "No pricing configuration found in subcategory hierarchy"
      );
    }
  }

  if (!config) {
    throw appError(
      400,
      "VALIDATION_ERROR",
      "Provide variantId, productId, or subcategoryId to resolve pricing config"
    );
  }

  return { config, source, scope, pricingMode };
}

/**
 * Validate weight bands (delegates to the model static).
 * Throws 400 VALIDATION_ERROR on overlaps / invalid bands.
 */
function validateWeightBands(bands) {
  return SubcategoryPricing.validateWeightBands(bands);
}

/**
 * Compute a sample price across the three pricing modes with rounding.
 */
function computeSamplePrice(params) {
  return SubcategoryPricing.computeSamplePrice(params);
}

/**
 * Impact preview: affected product count + before/after sample.
 */
async function computeImpactPreview(params) {
  return SubcategoryPricing.computeImpactPreview(params);
}

module.exports = {
  appError,
  resolvePricingConfig,
  validateWeightBands,
  computeSamplePrice,
  computeImpactPreview
};
