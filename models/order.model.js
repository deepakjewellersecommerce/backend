const mongoose = require("mongoose");
const { ObjectId } = mongoose.Types;
const { METAL_TYPES } = require("./metal-price.model");
const { PRICING_MODES } = require("./product.model");
const DocumentSequence = require("./document-sequence.model");

/**
 * Price Breakdown Snapshot Schema
 * Stores complete pricing information at the time of order
 * Preserves historical pricing even if metal rates or configs change
 */
const priceBreakdownSnapshotSchema = new mongoose.Schema(
  {
    // Component breakdown at order time
    components: [
      {
        componentKey: {
          type: String,
          required: true
        },
        componentName: {
          type: String,
          required: true
        },
        calculationType: String,
        value: {
          type: Number,
          required: true
        },
        isFrozen: Boolean,
        isVisible: Boolean
      }
    ],
    // Metal information at order time
    metalType: {
      type: String,
      enum: Object.values(METAL_TYPES)
    },
    metalRate: {
      type: Number,
      required: true
    },
    metalCost: {
      type: Number,
      required: true
    },
    // Gemstone information at order time
    gemstones: [
      {
        name: String,
        weight: Number,
        pricePerCarat: Number,
        totalCost: Number
      }
    ],
    gemstoneCost: {
      type: Number,
      default: 0
    },
    // Totals
    subtotal: {
      type: Number,
      required: true
    },
    totalPrice: {
      type: Number,
      required: true
    },
    // Snapshot metadata
    snapshotAt: {
      type: Date,
      default: Date.now
    }
  },
  { _id: false }
);

/**
 * Order Item Schema (enhanced products array)
 */
const orderItemSchema = new mongoose.Schema(
  {
    product: {
      type: ObjectId,
      ref: "Product",
      required: true
    },
    // Product info at order time (denormalized for historical reference)
    productTitle: {
      type: String,
      required: true
    },
    productSlug: String,
    skuNo: String,
    productImageUrl: String,
    // Quantity and pricing
    quantity: {
      type: Number,
      required: true,
      min: 1
    },
    // Unit price at order time
    price: {
      type: Number,
      required: true
    },
    // Line total (price × quantity)
    lineTotal: {
      type: Number,
      required: true
    },
    // Weight information at order time
    grossWeight: Number,
    netWeight: Number,
    // Metal type at order time
    metalType: {
      type: String,
      enum: Object.values(METAL_TYPES)
    },
    // Pricing mode at order time
    pricingModeAtOrder: {
      type: String,
      enum: Object.values(PRICING_MODES)
    },
    // Complete price breakdown snapshot
    priceBreakdownSnapshot: priceBreakdownSnapshotSchema,
    // Variant (if applicable)
    variant: {
      type: ObjectId,
      ref: "ProductVarient",
      default: null
    },
    // Category path at order time
    categoryHierarchyPath: String
  },
  { _id: true }
);

/**
 * Order Schema
 */
const OrderSchema = new mongoose.Schema(
  {
    // Order identifier
    orderNumber: {
      type: String,
      unique: true,
      sparse: true
    },
    // Buyer
    buyer: {
      type: ObjectId,
      ref: "User",
      required: true
    },
    // Order items (enhanced from products)
    items: [orderItemSchema],
    // Legacy field - keep for backward compatibility
    products: [
      {
        product: {
          type: ObjectId,
          ref: "Product",
          required: true
        },
        quantity: {
          type: Number,
          required: true
        },
        price: {
          type: Number,
          required: true
        },
        variant: {
          type: ObjectId,
          ref: "ProductVarient",
          default: null
        }
      }
    ],
    // Order totals
    subtotal: {
      type: Number,
      default: 0
    },
    discountAmount: {
      type: Number,
      default: 0
    },
    shippingAmount: {
      type: Number,
      default: 0
    },
    taxAmount: {
      type: Number,
      default: 0
    },
    grandTotal: {
      type: Number,
      default: 0
    },
    // Coupon
    coupon_applied: {
      type: ObjectId,
      ref: "Coupon",
      default: null
    },
    couponCode: String,
    couponDiscount: Number,
    // Shipping
    shippingAddress: {
      name: String,
      phone: String,
      address: String,
      city: String,
      state: String,
      pincode: Number,
      country: {
        type: String,
        default: "India"
      }
    },
    // Payment
    payment_mode: {
      type: String,
      enum: ["COD", "ONLINE"],
      required: true
    },
    payment_status: {
      type: String,
      enum: ["PENDING", "COMPLETE", "FAILED", "REFUNDED"],
      required: true
    },
    // Order status
    order_status: {
      type: String,
      enum: [
        "PLACED",
        "CONFIRMED",
        "PROCESSING",
        "SHIPPED",
        "OUT_FOR_DELIVERY",
        "DELIVERED",
        "CANCELLED_BY_CUSTOMER",
        "CANCELLED_BY_ADMIN",
        "RETURNED",
        "REFUNDED"
      ],
      required: true,
      default: "PLACED"
    },
    // Status history
    statusHistory: [
      {
        status: String,
        timestamp: {
          type: Date,
          default: Date.now
        },
        note: String,
        updatedBy: String
      }
    ],
    // Payment gateway references
    cc_orderId: String,
    cc_bankRefNo: String,
    // Unique: one Razorpay payment pays for one order.
    razorpayPaymentId: { type: String, unique: true, sparse: true },
    paymentGatewayResponse: {
      type: mongoose.Schema.Types.Mixed
    },
    // Tracking
    trackingNumber: String,
    trackingUrl: String,
    // Delivery cost tracking
    deliveryPartner: { type: String, trim: true },
    shippingCostToPartner: { type: Number, default: 0 },
    // Notes
    customerNote: String,
    adminNote: String,
    // Timestamps for key events
    confirmedAt: Date,
    shippedAt: Date,
    deliveredAt: Date,
    cancelledAt: Date
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Indexes
OrderSchema.index({ orderNumber: 1 }, { unique: true, sparse: true });
OrderSchema.index({ buyer: 1 });
OrderSchema.index({ order_status: 1 });
OrderSchema.index({ payment_status: 1 });
OrderSchema.index({ createdAt: -1 });
OrderSchema.index({ "items.product": 1 });
OrderSchema.index({ "items.metalType": 1 });

// Virtual: Total item count
OrderSchema.virtual("totalItems").get(function () {
  return this.items.reduce((sum, item) => sum + item.quantity, 0);
});

// Pre-save: Generate order number
OrderSchema.pre("save", async function (next) {
  if (this.isNew && !this.orderNumber) {
    const date = new Date();
    const month = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}`;
    const prefix = `DJ${month}`;
    const next = await DocumentSequence.allocate(
      { docType: "ORDER", series: "DJ", fiscalYear: month, branch: "MAIN" },
      async () => {
        const last = await this.constructor
          .findOne({ orderNumber: new RegExp(`^${prefix}\\d+$`) }, "orderNumber")
          .sort({ orderNumber: -1 })
          .collation({ locale: "en", numericOrdering: true })
          .lean();
        return last ? Number(last.orderNumber.slice(prefix.length)) : 0;
      }
    );
    this.orderNumber = `${prefix}${String(next).padStart(6, "0")}`;
  }

  // Add status to history if changed (skip if updateStatus() already handled it)
  if (this.isModified("order_status") && !this._skipStatusHistoryPush) {
    this.statusHistory.push({
      status: this.order_status,
      timestamp: new Date()
    });
  }

  next();
});

/**
 * Static: Create order with price snapshots
 * Takes cart items and creates order with complete pricing snapshots
 */
OrderSchema.statics.createWithSnapshots = async function (
  orderData,
  { capDiscount = false, shippingFor, settle } = {}
) {
  const { Product } = require("./product.model");
  const ProductVariant = require("./product_varient");

  const items = [];
  let subtotal = 0;

  for (const cartItem of orderData.cartItems) {
    // Not a schema rule: older orders with a fraction must stay editable.
    if (!Number.isInteger(Number(cartItem.quantity)))
      throw new Error("Quantity must be a whole number.");

    const product = await Product.findById(cartItem.productId).populate(
      "subcategoryId"
    );

    const variant = cartItem.variantId
      ? await ProductVariant.findById(cartItem.variantId)
      : null;

    if (!product) {
      throw new Error(`Product not found: ${cartItem.productId}`);
    }

    // Calculate price if needed
    if (!product.priceBreakdown || !product.priceBreakdown.lastCalculated) {
      await product.calculatePrice();
    }

    // A variant has its own price and weights. It must belong to this product.
    if (cartItem.variantId) {
      if (!variant || String(variant.productId) !== String(product._id))
        throw new Error(`Variant not found: ${cartItem.variantId}`);
      if (!(variant.calculatedPrice > 0)) await variant.calculatePrice();
      if (!(variant.calculatedPrice > 0))
        throw new Error(`Variant has no price: ${cartItem.variantId}`);
    }
    const priced = variant || product;
    const breakdown = priced.priceBreakdown || product.priceBreakdown;

    const unitPrice = priced.calculatedPrice;
    const lineTotal = unitPrice * cartItem.quantity;
    subtotal += lineTotal;

    // Create snapshot from current product state
    const snapshot = {
      components: breakdown.components.map((c) => ({
        componentKey: c.componentKey,
        componentName: c.componentName,
        value: c.value,
        isFrozen: c.isFrozen,
        isVisible: c.isVisible
      })),
      metalType: product.metalType,
      metalRate: breakdown.metalRate ?? 0,
      metalCost: breakdown.metalCost ?? 0,
      gemstones: (variant?.gemstones || []).map((g) => ({
        name: g.customName || g.name,
        weight: g.weight,
        pricePerCarat: g.pricePerCarat,
        totalCost: g.totalCost
      })),
      gemstoneCost: breakdown.gemstoneCost,
      subtotal: breakdown.subtotal ?? unitPrice,
      totalPrice: breakdown.totalPrice ?? unitPrice,
      snapshotAt: new Date()
    };

    items.push({
      product: product._id,
      productTitle: product.productTitle,
      productSlug: product.productSlug,
      skuNo: product.skuNo,
      productImageUrl: product.productImageUrl?.[0] || null,
      quantity: cartItem.quantity,
      price: unitPrice,
      lineTotal,
      grossWeight: priced.grossWeight || product.grossWeight,
      netWeight: priced.netWeight || product.netWeight,
      metalType: product.metalType,
      pricingModeAtOrder: product.pricingMode,
      priceBreakdownSnapshot: snapshot,
      variant: cartItem.variantId || null,
      categoryHierarchyPath: product.categoryHierarchyPath
    });
  }

  // Calculate totals
  let discountAmount = orderData.discountAmount || 0;
  if (capDiscount) {
    const coupon =
      orderData.coupon_applied &&
      (await mongoose.model("Coupon").findById(orderData.coupon_applied));
    discountAmount = Math.min(
      discountAmount,
      coupon ? coupon.calculateDiscount(subtotal) : 0
    );
  }
  const shippingAmount = shippingFor
    ? await shippingFor(subtotal)
    : orderData.shippingAmount || 0;
  const taxAmount = orderData.taxAmount || 0;
  const grandTotal = subtotal - discountAmount + shippingAmount + taxAmount;

  // Build legacy products array for backward compatibility
  const products = items.map((item) => ({
    product: item.product,
    quantity: item.quantity,
    price: item.price,
    variant: item.variant || null
  }));

  return this.create({
    ...orderData,
    items,
    products,
    subtotal,
    discountAmount,
    shippingAmount,
    taxAmount,
    grandTotal,
    // Payment fields that depend on the total worked out here.
    ...(await settle?.(grandTotal)),
    statusHistory: [
      {
        status: "PLACED",
        timestamp: new Date()
      }
    ]
  });
};

/**
 * Instance method: Get order summary
 */
OrderSchema.methods.getSummary = function () {
  return {
    orderNumber: this.orderNumber,
    status: this.order_status,
    paymentStatus: this.payment_status,
    totalItems: this.totalItems,
    subtotal: this.subtotal,
    discountAmount: this.discountAmount,
    shippingAmount: this.shippingAmount,
    taxAmount: this.taxAmount,
    grandTotal: this.grandTotal,
    createdAt: this.createdAt
  };
};

/**
 * Valid status transitions — defines allowed next statuses for each current status.
 * This is the single source of truth for the order state machine.
 */
const VALID_STATUS_TRANSITIONS = {
  PLACED:                ["CONFIRMED", "CANCELLED_BY_CUSTOMER", "CANCELLED_BY_ADMIN"],
  CONFIRMED:             ["PROCESSING", "CANCELLED_BY_CUSTOMER", "CANCELLED_BY_ADMIN"],
  PROCESSING:            ["SHIPPED", "CANCELLED_BY_ADMIN"],
  SHIPPED:               ["OUT_FOR_DELIVERY", "CANCELLED_BY_ADMIN"],
  OUT_FOR_DELIVERY:      ["DELIVERED", "CANCELLED_BY_ADMIN"],
  DELIVERED:             ["RETURNED"],
  CANCELLED_BY_CUSTOMER: ["REFUNDED"],
  CANCELLED_BY_ADMIN:    ["REFUNDED"],
  RETURNED:              ["REFUNDED"],
  REFUNDED:              [],  // terminal state
};

/**
 * Instance method: Update status with note
 * Validates transition before applying.
 * Also enforces payment-status locks:
 *   - ONLINE orders: cannot advance past PLACED until payment_status is COMPLETE
 *   - COD orders: cannot be marked DELIVERED unless payment_status is COMPLETE
 */
OrderSchema.methods.updateStatus = async function (newStatus, note, updatedBy) {
  const currentStatus = this.order_status;
  const allowed = VALID_STATUS_TRANSITIONS[currentStatus] || [];

  if (!allowed.includes(newStatus)) {
    const err = new Error(
      `Invalid status transition: ${currentStatus} → ${newStatus}. Allowed: ${allowed.join(", ") || "none (terminal state)"}`
    );
    err.statusCode = 400;
    throw err;
  }

  // ── Payment lock: ONLINE orders ───────────────────────────────────────────
  // Once placed, an ONLINE order must have a completed payment before it can
  // advance to any downstream status (CONFIRMED, PROCESSING, SHIPPED, etc.).
  // Cancellations are always allowed regardless of payment status.
  const CANCELLATION_STATUSES = ["CANCELLED_BY_CUSTOMER", "CANCELLED_BY_ADMIN", "REFUNDED"];
  if (
    this.payment_mode === "ONLINE" &&
    this.payment_status !== "COMPLETE" &&
    !CANCELLATION_STATUSES.includes(newStatus)
  ) {
    const err = new Error(
      `Cannot advance order to "${newStatus}": payment has not been completed. Complete the payment first.`
    );
    err.statusCode = 400;
    throw err;
  }

  // ── Payment lock: COD orders ──────────────────────────────────────────────
  // A COD order can only be marked DELIVERED once the cash has been collected
  // (i.e. payment_status must be COMPLETE at the time of this transition).
  if (
    this.payment_mode === "COD" &&
    newStatus === "DELIVERED" &&
    this.payment_status !== "COMPLETE"
  ) {
    const err = new Error(
      `Cannot mark COD order as DELIVERED: payment has not been collected. Update payment status to COMPLETE first.`
    );
    err.statusCode = 400;
    throw err;
  }

  this.order_status = newStatus;
  this.statusHistory.push({
    status: newStatus,
    timestamp: new Date(),
    note,
    updatedBy
  });

  // Flag to prevent pre-save hook from duplicating the history entry
  this._skipStatusHistoryPush = true;

  // Set timestamp for key events
  switch (newStatus) {
    case "CONFIRMED":
      this.confirmedAt = new Date();
      break;
    case "SHIPPED":
      this.shippedAt = new Date();
      break;
    case "DELIVERED":
      this.deliveredAt = new Date();
      break;
    case "CANCELLED_BY_CUSTOMER":
    case "CANCELLED_BY_ADMIN":
      this.cancelledAt = new Date();
      break;
  }

  const result = await this.save();
  this._skipStatusHistoryPush = false;
  return result;
};

mongoose.model("User_Order", OrderSchema);

module.exports.User_Order = mongoose.model("User_Order");
module.exports.OrderSchema = OrderSchema;
