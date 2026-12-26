const { escapeRegex } = require("../utility/escape-regex");
const mongoose = require("mongoose");
const User_Order = mongoose.model("User_Order");
const User = mongoose.model("User");
const User_Cart = mongoose.model("User_Cart");
const Product = mongoose.model("Product");
const asynchandler = require("express-async-handler");
const {
  errorRes,
  successRes,
  internalServerError,
  razorpayInstance,
} = require("../utility");
const crypto = require("crypto");
const qs = require("querystring");
const ccav = require("../utility/ccavutil");
const catchAsync = require("../utility/catch-async");
const ProductVariant = require("../models/product_varient");
const Constant = require("../models/constant.model");
const { buildPaginatedSortedFilteredQuery } = require("../utility/mogoose");
const { addProductUpdateNotification } = require("./notification.controller");
const { startOfDayIST, endOfDayIST } = require("../utility/date");
require("dotenv").config();

const HIGH_VALUE_THRESHOLD = 200000; // ₹2,00,000 — must match pan.controller.js

// Constant values are admin-typed strings; anything but a non-negative number is unset.
const toAmount = (value) => {
  const n = Number(value?.trim() || NaN);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

const codShipping = async (subtotal) => {
  const constants = await Constant.find({
    name: { $in: ["purchase-threshold", "shipping-charges"] },
  });
  const amountOf = (name) => toAmount(constants.find((c) => c.name === name)?.value);
  const threshold = amountOf("purchase-threshold");
  // The admin form saves 0 when nothing is set, so 0 means "not set", not "always free".
  if (threshold && subtotal >= threshold) return 0;
  const charges = amountOf("shipping-charges");
  if (charges === null) console.warn("shipping-charges is missing or invalid; charging no shipping.");
  return charges ?? 0;
};

const refuse = (status, message) => {
  throw Object.assign(new Error(message), { refusalStatus: status });
};

module.exports.placeOrder_post = catchAsync(async (req, res) => {
  const { products, shippingAddress, payment_mode,
          coupon_applied, taxAmount } = req.body;
  const { _id: userId } = req.user;

  // Strings would concatenate into grandTotal, negatives would lower it.
  if (taxAmount != null && taxAmount !== "" && !(Number.isFinite(taxAmount) && taxAmount >= 0))
    return errorRes(res, 400, "Invalid order amounts.");
  if (coupon_applied && !mongoose.isObjectIdOrHexString(coupon_applied))
    return errorRes(res, 400, "Invalid coupon.");

  if (!products || products.length === 0)
    return errorRes(res, 400, "Cart is empty.");

  // ── Payment lock: ONLINE orders must not be placed via this endpoint ─────
  // ONLINE orders are created only after payment is verified through the
  // dedicated payment-gateway routes (Razorpay / Stripe / CCAvenue).
  // Hitting this endpoint with payment_mode=ONLINE would create an unpaid order.
  if ((payment_mode || "COD") === "ONLINE") {
    return errorRes(res, 400, "ONLINE orders must be placed through the payment gateway. Use the Razorpay or Stripe checkout flow.");
  }

  // Map frontend products format to cartItems expected by createWithSnapshots
  const cartItems = products.map((item) => ({
    productId: item.product,
    quantity: item.quantity,
    variantId: item.variant || null
  }));

  // Every order here is COD, so above the limit it is always refused.
  const checkHighValue = async (grandTotal) => {
    if (grandTotal <= HIGH_VALUE_THRESHOLD) return;
    const buyer = await User.findById(userId).select("pan");
    // Rule 1: PAN must be verified for any order above ₹2L
    if (!buyer?.pan?.verified) refuse(403, "PAN_VERIFICATION_REQUIRED");
    // Rule 2: COD cannot exceed ₹2L — remainder must be paid online
    refuse(400, "COD_LIMIT_EXCEEDED");
  };

  let order;
  try {
    order = await User_Order.createWithSnapshots({
      cartItems,
      buyer: userId,
      shippingAddress,
      payment_mode: "COD",
      payment_status: "PENDING",
      coupon_applied: coupon_applied || undefined,
      // Capped to what the coupon gives, so this means "the coupon's full discount".
      discountAmount: Infinity,
      taxAmount
    }, { capDiscount: true, shippingFor: codShipping, settle: checkHighValue });
  } catch (error) {
    if (!error.refusalStatus) throw error;
    return errorRes(res, error.refusalStatus, error.message);
  }

  return successRes(res, {
    message: "Order placed successfully.",
    data: order,
  });
});

module.exports.getAllOrders_get = catchAsync(async (req, res) => {
  const { search, payment_status, order_status, startDate, endDate } = req.query;

  const filter = {};

  // ── Status filters (direct field match) ──
  const VALID_PAYMENT_STATUSES = ["PENDING", "COMPLETE", "FAILED", "REFUNDED"];
  const VALID_ORDER_STATUSES = [
    "PLACED", "CONFIRMED", "PROCESSING", "SHIPPED", "OUT_FOR_DELIVERY",
    "DELIVERED", "CANCELLED_BY_CUSTOMER", "CANCELLED_BY_ADMIN", "RETURNED", "REFUNDED",
  ];
  if (payment_status && VALID_PAYMENT_STATUSES.includes(payment_status)) {
    filter.payment_status = payment_status;
  }
  if (order_status && VALID_ORDER_STATUSES.includes(order_status)) {
    filter.order_status = order_status;
  }

  // ── Date range on createdAt (IST aware) ──
  const start = startDate ? startOfDayIST(startDate) : null;
  const end = endDate ? endOfDayIST(endDate) : null;
  if (start || end) {
    filter.createdAt = {};
    if (start) filter.createdAt.$gte = start;
    if (end) filter.createdAt.$lte = end;
  }

  // ── Search: shippingAddress fields + buyer lookup ──
  if (search && search.trim()) {
    const s = search.trim();
    // Look up users by name or phone (phoneNumber is Number, use $expr for phone)
    const userMatches = await User.find({
      $or: [
        { name: { $regex: escapeRegex(s), $options: "i" } },
        { $expr: { $regexMatch: { input: { $toString: "$phoneNumber" }, regex: escapeRegex(s), options: "i" } } },
      ],
    }).select("_id");
    const buyerIds = userMatches.map((u) => u._id);

    filter.$or = [
      { "shippingAddress.name": { $regex: escapeRegex(s), $options: "i" } },
      { "shippingAddress.phone": { $regex: escapeRegex(s), $options: "i" } },
      ...(buyerIds.length ? [{ buyer: { $in: buyerIds } }] : []),
    ];
  }

  // ── Unified Metrics Aggregation ──
  // We use $facet to get both the list and the summary metrics in a single query
  // This ensures perfect synchronization between the cards and the table.
  const page = Number(req.query.page) || 1;
  const limit = Math.min(Number(req.query.limit) || 10, 100);
  const skip = (page - 1) * limit;

  const aggregation = await User_Order.aggregate([
    { $match: filter },
    {
      $facet: {
        // Branch 1: The Paginated Data
        metadata: [{ $count: "total" }],
        metrics: [
          {
            $group: {
              _id: null,
              totalOrders: { $sum: 1 },
              completedOrders: {
                $sum: { $cond: [{ $eq: ["$order_status", "DELIVERED"] }, 1, 0] },
              },
              totalRevenue: { $sum: "$grandTotal" },
              // Repeat users: Count users who have more than 1 order in this filter
              // (Note: This is relative to the current filter)
              buyerIds: { $push: "$buyer" },
            },
          },
        ],
        data: [
          { $sort: { createdAt: -1 } },
          { $skip: skip },
          { $limit: limit },
          // Manual population simulation since we are in aggregate
          {
            $lookup: {
              from: "users",
              localField: "buyer",
              foreignField: "_id",
              as: "buyer",
            },
          },
          { $unwind: { path: "$buyer", preserveNullAndEmptyArrays: true } },
          {
            $lookup: {
              from: "coupons",
              localField: "coupon_applied",
              foreignField: "_id",
              as: "coupon_applied",
            },
          },
          {
            $unwind: {
              path: "$coupon_applied",
              preserveNullAndEmptyArrays: true,
            },
          },
        ],
      },
    },
  ]);

  if (!aggregation || !aggregation.length) {
    return successRes(res, {
      data: [],
      page,
      limit,
      total: 0,
      summary: {
        totalOrders: 0,
        completedOrders: 0,
        avgOrderValue: 0,
        repeatRate: 0,
        totalRevenue: 0,
      },
    });
  }

  const result = aggregation[0];
  const total = result.metadata[0]?.total || 0;
  const metrics = result.metrics[0] || {
    totalOrders: 0,
    completedOrders: 0,
    totalRevenue: 0,
    buyerIds: [],
  };

  // Calculate Average Order Value
  const avgOrderValue = total > 0 ? (metrics.totalRevenue || 0) / total : 0;

  // Calculate Repeat Rate (simplified for dashboard)
  const validBuyerIds = (metrics.buyerIds || []).filter(Boolean);
  const uniqueBuyers = new Set(
    validBuyerIds.map((id) => id?.toString())
  ).size;
  const repeatRate =
    total > 0 ? ((total - uniqueBuyers) / total) * 100 : 0;

  const response = {
    data: result.data || [],
    page,
    limit,
    total,
    summary: {
      totalOrders: metrics.totalOrders || 0,
      completedOrders: metrics.completedOrders || 0,
      avgOrderValue: Math.round(avgOrderValue * 100) / 100,
      repeatRate: Math.round(repeatRate * 10) / 10,
      totalRevenue: metrics.totalRevenue || 0,
    },
  };

  successRes(res, response);
});

module.exports.exportOrders_get = catchAsync(async (req, res) => {
  const { search, payment_status, order_status, startDate, endDate } = req.query;

  const filter = {};

  // Apply filters identically to getAllOrders_get
  const VALID_PAYMENT_STATUSES = ["PENDING", "COMPLETE", "FAILED", "REFUNDED"];
  const VALID_ORDER_STATUSES = [
    "PLACED", "CONFIRMED", "PROCESSING", "SHIPPED", "OUT_FOR_DELIVERY",
    "DELIVERED", "CANCELLED_BY_CUSTOMER", "CANCELLED_BY_ADMIN", "RETURNED", "REFUNDED",
  ];
  if (payment_status && VALID_PAYMENT_STATUSES.includes(payment_status)) {
    filter.payment_status = payment_status;
  }
  if (order_status && VALID_ORDER_STATUSES.includes(order_status)) {
    filter.order_status = order_status;
  }

  const start = startDate ? startOfDayIST(startDate) : null;
  const end = endDate ? endOfDayIST(endDate) : null;
  if (start || end) {
    filter.createdAt = {};
    if (start) filter.createdAt.$gte = start;
    if (end) filter.createdAt.$lte = end;
  }

  if (search && search.trim()) {
    const s = search.trim();
    // Look up users by name or phone (phoneNumber is Number, use $expr for phone)
    const userMatches = await User.find({
      $or: [
        { name: { $regex: escapeRegex(s), $options: "i" } },
        { $expr: { $regexMatch: { input: { $toString: "$phoneNumber" }, regex: escapeRegex(s), options: "i" } } },
      ],
    }).select("_id");
    const buyerIds = userMatches.map((u) => u._id);

    filter.$or = [
      { orderNumber: { $regex: escapeRegex(s), $options: "i" } },
      { "shippingAddress.name": { $regex: escapeRegex(s), $options: "i" } },
      { "shippingAddress.phone": { $regex: escapeRegex(s), $options: "i" } },
      ...(buyerIds.length ? [{ buyer: { $in: buyerIds } }] : []),
    ];
  }

  // Get all matching orders unpaginated
  const orders = await User_Order.find(filter)
    .sort("-createdAt")
    .populate([
      { path: "buyer", select: "name email phoneNumber" },
      { path: "coupon_applied", select: "code" },
    ]);

  // Transform data for CSV
  const csvData = orders.map((order) => ({
    "Order ID": order.orderNumber || "N/A",
    "Order Date": order.createdAt ? new Date(order.createdAt).toLocaleDateString("en-IN") : "N/A",
    "Customer Name": order.shippingAddress?.name || order.buyer?.name || "N/A",
    "Customer Phone": order.shippingAddress?.phone || order.buyer?.phoneNumber || "N/A",
    "Total Amount": order.grandTotal || 0,
    "Status": order.order_status || "N/A",
    "Payment Status": order.payment_status || "N/A",
    "Payment Mode": order.payment_mode || "N/A",
    "Items Count": order.items?.length || order.products?.length || 0,
    "Delivery Address": order.shippingAddress?.address || "N/A",
  }));

  return successRes(res, {
    data: csvData,
    total: csvData.length
  });
});

module.exports.userOrderDetails_get = catchAsync(async (req, res) => {
  const { orderId } = req.params;
  const { _id: userId } = req.user;

  if (!orderId) return errorRes(res, 400, "Order Id is required.");
  
  // Validate ObjectId format
  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    return errorRes(res, 400, "Invalid Order ID format.");
  }

  const order = await User_Order.findById(orderId).populate([
    { path: "buyer", select: "_id displayName email" },
    {
      path: "products.product",
    },
    {
      path: "products.variant",
    },
    {
      path: "coupon_applied",
    },
  ]);

  if (!order) return errorRes(res, 404, "Order not found.");

  if (String(order.buyer._id) !== String(userId))
    return errorRes(res, 403, "Unauthorized.");

  successRes(res, { data: order });
});

module.exports.adminOrderDetails_get = catchAsync(async (req, res) => {
  const orderId = req.params.orderId ?? "";

  if (!Boolean(orderId)) return errorRes(res, 400, "Order Id is required.");
  
  // Validate ObjectId format
  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    return errorRes(res, 400, "Invalid Order ID format.");
  }

  const order = await User_Order.findById(orderId).populate([
    { path: "buyer", select: "_id displayName email" },
    {
      path: "products.product",
    },
    {
      path: "products.variant",
      populate: {
        path: "color",
      },
    },
    {
      path: "coupon_applied",
    },
  ]);

  if (!order) return errorRes(res, 404, "Order not found.");

  successRes(res, { data: order });
});

module.exports.adminDownloadInvoice = catchAsync(async (req, res) => {
  const { orderId } = req.params;
  const fs = require("fs");

  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    return errorRes(res, 400, "Invalid Order ID.");
  }

  const order = await User_Order.findById(orderId).populate([
    { path: "buyer", select: "name email phoneNumber" },
    { path: "products.product", select: "productTitle skuNo" },
    { path: "items.product", select: "productTitle skuNo" },
  ]);

  if (!order) return errorRes(res, 404, "Order not found.");

  const InvoiceService = require("../services/invoice.service");
  const { filePath, fileName } = await InvoiceService.generateInvoice(order, order.buyer);

  res.download(filePath, fileName, (err) => {
    if (err) console.error("Invoice download error:", err);
    fs.unlink(filePath, () => {});
  });
});

// ── GST Monthly Report ────────────────────────────────────────────────────────
// GET /admin/order/gst-report?year=2025&month=3   (month is 1-based)
// GET /admin/order/gst-report?year=2025            (full year, all months)
module.exports.getGstReport = catchAsync(async (req, res) => {
  const { year, month } = req.query;
  if (!year) return errorRes(res, 400, "year is required");

  const y = parseInt(year, 10);
  let startDate, endDate;

  if (month) {
    const m = parseInt(month, 10); // 1-based
    startDate = new Date(y, m - 1, 1);
    endDate   = new Date(y, m, 1);
  } else {
    startDate = new Date(y, 0, 1);
    endDate   = new Date(y + 1, 0, 1);
  }

  // Only completed/paid orders
  const matchStage = {
    $match: {
      createdAt: { $gte: startDate, $lt: endDate },
      payment_status: { $in: ["COMPLETE"] },
      order_status: { $nin: ["CANCELLED", "REFUNDED", "RETURNED"] },
    },
  };

  // Monthly breakdown aggregation
  const monthlyPipeline = [
    matchStage,
    {
      $group: {
        _id: { month: { $month: "$createdAt" }, year: { $year: "$createdAt" } },
        orderCount:    { $sum: 1 },
        taxableValue:  { $sum: "$subtotal" },
        totalTax:      { $sum: "$taxAmount" },
        totalDiscount: { $sum: "$discountAmount" },
        totalShipping: { $sum: "$shippingAmount" },
        grandTotal:    { $sum: "$grandTotal" },
        codOrders:     { $sum: { $cond: [{ $eq: ["$payment_mode", "COD"] }, 1, 0] } },
        onlineOrders:  { $sum: { $cond: [{ $eq: ["$payment_mode", "ONLINE"] }, 1, 0] } },
      },
    },
    { $sort: { "_id.year": 1, "_id.month": 1 } },
  ];

  // Order-level detail for CSV export
  const detailPipeline = [
    matchStage,
    {
      $lookup: {
        from: "users",
        localField: "buyer",
        foreignField: "_id",
        as: "buyerInfo",
      },
    },
    { $unwind: { path: "$buyerInfo", preserveNullAndEmptyArrays: true } },
    {
      $project: {
        orderNumber:    1,
        createdAt:      1,
        payment_mode:   1,
        subtotal:       1,
        taxAmount:      1,
        discountAmount: 1,
        shippingAmount: 1,
        grandTotal:     1,
        "shippingAddress.name": 1,
        "shippingAddress.phone": 1,
        "buyerInfo.email": 1,
        "buyerInfo.pan.number": 1,
        "buyerInfo.pan.verified": 1,
      },
    },
    { $sort: { createdAt: 1 } },
  ];

  // Totals summary
  const summaryPipeline = [
    matchStage,
    {
      $group: {
        _id: null,
        orderCount:    { $sum: 1 },
        taxableValue:  { $sum: "$subtotal" },
        totalTax:      { $sum: "$taxAmount" },
        totalDiscount: { $sum: "$discountAmount" },
        totalShipping: { $sum: "$shippingAmount" },
        grandTotal:    { $sum: "$grandTotal" },
        highValueOrders: { $sum: { $cond: [{ $gte: ["$grandTotal", 200000] }, 1, 0] } },
      },
    },
  ];

  const [monthly, orders, summaryArr] = await Promise.all([
    User_Order.aggregate(monthlyPipeline),
    User_Order.aggregate(detailPipeline),
    User_Order.aggregate(summaryPipeline),
  ]);

  const summary = summaryArr[0] || {
    orderCount: 0, taxableValue: 0, totalTax: 0,
    totalDiscount: 0, totalShipping: 0, grandTotal: 0, highValueOrders: 0,
  };

  // Mask PAN for display (show only last 4 chars)
  const maskedOrders = orders.map((o) => {
    const pan = o.buyerInfo?.pan?.number;
    return {
      ...o,
      buyerInfo: o.buyerInfo
        ? {
            ...o.buyerInfo,
            pan: pan
              ? { number: pan.slice(0, 2) + "XXXXX" + pan.slice(7), verified: o.buyerInfo.pan.verified }
              : null,
          }
        : null,
    };
  });

  successRes(res, {
    period: { year: y, month: month ? parseInt(month, 10) : null, startDate, endDate },
    summary,
    monthly,
    orders: maskedOrders,
  });
});

module.exports.getYearWiseorder = asynchandler(async (req, res) => {
  const { year, limit, page } = req.query;
  if (!limit || !page || !year) {
    return errorRes(res, 400, "At least year is required");
  } else if (!limit || !page) {
    const startDate = new Date(year, 0, 1);
    const endDate = new Date(year + 1, 0, 1);
    const query = {
      createdAt: {
        $gte: startDate,
        $lt: endDate,
      },
    };
    const result = await User_Order.find(query);
    if (result) {
      successRes(res, result);
    } else {
      internalServerError(res, "Failed to get the desired orders");
    }
  } else {
    const startDate = new Date(year, 0, 1);
    const endDate = new Date(year + 1, 0, 1);
    const query = {
      createdAt: {
        $gte: startDate,
        $lt: endDate,
      },
    };
    const findData = await User_Order.find(query);
    if (findData) {
      const startIndex = (page - 1) * limit;
      const endIndex = page * limit;
      const result = findData.slice(startIndex, endIndex);
      const finalResult = {
        result: result,
        totalPage: Math.ceil(findData.length / limit),
      };
      successRes(res, finalResult);
    } else {
      internalServerError(res, "Cannot find the results");
    }
  }
});

module.exports.userPreviousOrders_get = catchAsync(async (req, res) => {
  const { _id } = req.user;

  User_Order.find({ buyer: _id })
    .sort("-createdAt")
    .populate([
      { path: "buyer", select: "_id displayName email" },
      {
        path: "products.product",
        select:
          "_id displayName brand_title color price product_category displayImage availability",
      },
      {
        path: "coupon_applied",
        select: "_id code condition min_price discount_percent is_active",
      },
    ])
    .then((orders) => successRes(res, { orders }))
    .catch((err) => internalServerError(res, err));
});

module.exports.updateOrder_post = catchAsync(async (req, res) => {
  const { orderId } = req.params;
  const { payment_status, order_status, trackingNumber, trackingUrl, adminNote, deliveryPartner, shippingCostToPartner } = req.body;

  if (!orderId) return errorRes(res, 400, "Order Id is required.");

  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    return errorRes(res, 400, "Invalid Order ID format.");
  }

  if (!payment_status && !order_status && !trackingNumber && !trackingUrl && !adminNote && deliveryPartner === undefined && shippingCostToPartner === undefined) {
    return errorRes(res, 400, "No updates provided.");
  }

  const order = await User_Order.findById(orderId);
  if (!order) return errorRes(res, 404, "Order does not exist.");

  // Update payment status directly
  if (payment_status) {
    order.payment_status = payment_status;
  }

  // Update tracking info
  if (trackingNumber !== undefined) order.trackingNumber = trackingNumber;
  if (trackingUrl !== undefined) order.trackingUrl = trackingUrl;
  if (adminNote !== undefined) order.adminNote = adminNote;
  if (deliveryPartner !== undefined) order.deliveryPartner = deliveryPartner;
  if (shippingCostToPartner !== undefined) order.shippingCostToPartner = shippingCostToPartner;

  // Update order status using the model's instance method (handles statusHistory + event timestamps + transition validation)
  if (order_status && order_status !== order.order_status) {
    try {
      await order.updateStatus(order_status, adminNote || undefined, "admin");
    } catch (err) {
      if (err.statusCode === 400) {
        return errorRes(res, 400, err.message);
      }
      throw err;
    }
  } else {
    await order.save();
  }

  // Populate for response
  await order.populate([
    { path: "buyer", select: "_id displayName email" },
    { path: "products.product" },
    { path: "products.variant" },
    { path: "coupon_applied" },
  ]);

  return successRes(res, {
    updatedOrder: order,
    message: "Order updated successfully.",
  });
});

module.exports.userOrderUpadte_put = catchAsync(async (req, res) => {
  const { orderId } = req.params;
  const { _id: userId } = req.user;
  const { products } = req.body;

  if (!orderId) return errorRes(res, 400, "Order Id is required.");
  
  // Validate ObjectId format
  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    return errorRes(res, 400, "Invalid Order ID format.");
  }

  const order = await User_Order.findById(orderId);

  if (!order) return errorRes(res, 404, "Order not found.");

  if(order.order_status === "CANCELLED") return errorRes(res, 400, "Order is already cancelled.");

  if(order.order_status !== "PLACED") return errorRes(res, 400, "Order is already Shipped.");

  if (String(order.buyer) !== String(userId))
    return errorRes(res, 403, "Unauthorized.");

  const newProducts = order.products.map((item) => {
    const newQuantity = products.find(
      (prod) => String(prod.product) == String(item.product)
    );
    console.log(JSON.stringify(products));

    if (!newQuantity) return item;

    if (newQuantity.quantity > item.quantity)
      return errorRes(
        res,
        400,
        `Cannot increase quantity of product ${item.product.displayName} more than ${item.quantity}.`
      );

    return {
      product: item.product,
      variant: item.variant,
      quantity: newQuantity.quantity,
      price: item.price,
    };
  });

  order.products = newProducts;

  const updatedOrder = await order.save();
  const notification = await addProductUpdateNotification(userId, orderId);
  successRes(res, {
    updatedOrder,
    message: "Order updated successfully.",
  });
});

// rzp
module.exports.createRzpOrder_post = async (req, res) => {
  if (!razorpayInstance) {
    return internalServerError(res, { message: "Razorpay is not configured on this server." });
  }

  const { amount, currency, receipt, notes } = req.body;

  razorpayInstance.orders.create(
    { amount, currency, receipt, notes },
    (err, order) => {
      if (!err) successRes(res, { order });
      else internalServerError(res, err);
    }
  );
};

module.exports.rzpPaymentVerification = async (req, res) => {
  const { _id: userId } = req.user;

  try {
    const {
      orderCreationId,
      razorpayPaymentId,
      razorpayOrderId,
      razorpaySignature,
      products,
      coupon_applied,
      shippingAddress,
      discountAmount,
      shippingAmount,
      taxAmount,
    } = req.body;

    const shasum = crypto.createHmac("sha256", process.env.RAZORPAY_KEY_SECRET);
    shasum.update(`${orderCreationId}|${razorpayPaymentId}`);
    const digest = shasum.digest("hex");

    if (digest !== razorpaySignature) {
      // Nothing is saved for an unsigned request; the id is enough to look the payment up.
      console.warn("Razorpay signature mismatch:", razorpayPaymentId);
      return errorRes(res, 400, "Transaction not legit!.");
    }

    // One order per payment and per Razorpay order (older orders only have the latter).
    const used = await User_Order.findOne({
      $or: [
        { razorpayPaymentId },
        {
          cc_orderId: orderCreationId,
          payment_status: { $ne: "FAILED" },
          // A record still awaiting review may be retried.
          "paymentGatewayResponse.paymentId": { $exists: false },
        },
        // Including a review record someone has since marked paid.
        { cc_orderId: orderCreationId, payment_status: { $in: ["COMPLETE", "REFUNDED"] } },
      ],
    });
    if (used) {
      // A different payment on a used order is money a person has to refund.
      if ((used.razorpayPaymentId || used.paymentGatewayResponse?.paymentId) !== razorpayPaymentId)
        console.warn("Razorpay payment on a used order, check for refund:", razorpayPaymentId);
      return errorRes(res, 409, "This payment has already been used.");
    }

    // Map frontend products to cartItems
    const cartItems = (products || []).map((item) => ({
      productId: item.product,
      quantity: item.quantity,
      variantId: item.variant || null
    }));

    // A bad amount counts as 0, so it can only raise what must have been paid.
    const amount = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);
    const orderData = {
      cartItems,
      buyer: userId,
      shippingAddress,
      payment_mode: "ONLINE",
      cc_orderId: orderCreationId,
      coupon_applied: coupon_applied || undefined,
      discountAmount: amount(discountAmount),
      shippingAmount: amount(shippingAmount),
      taxAmount: amount(taxAmount),
    };

    // The signature does not cover the amount, so ask Razorpay what was paid.
    let payment = {};
    try {
      payment = await razorpayInstance.payments.fetch(razorpayPaymentId);
    } catch (err) {
      console.error("Razorpay payment fetch failed:", razorpayPaymentId);
    }
    const paidFor = (grandTotal) =>
      payment.status === "captured" &&
      payment.order_id === orderCreationId &&
      payment.currency === "INR" &&
      payment.amount === toPaise(grandTotal);

    await User_Order.init().catch((err) => console.error("Order index build failed:", err.message));

    const gatewayResponse = {
      paymentId: razorpayPaymentId,
      amount: payment.amount,
      currency: payment.currency,
      status: payment.status,
    };
    const review = {
      cc_orderId: orderCreationId,
      payment_status: "PENDING",
      "paymentGatewayResponse.paymentId": razorpayPaymentId,
    };
    const unverified = () =>
      errorRes(res, 400, "Payment could not be verified. Please contact support.");
    // Shared by both review saves, so the unique index allows one per payment.
    const reviewNumber = `REVIEW-${razorpayPaymentId}`;
    // A retry that still cannot complete must not pile up records.
    const underReview = await User_Order.findOne(review);
    if (underReview && payment.status !== "captured") return unverified();

    const createOrder = () => User_Order.createWithSnapshots(orderData, {
      capDiscount: true,
      settle: (grandTotal) => {
        if (paidFor(grandTotal)) return { payment_status: "COMPLETE", razorpayPaymentId };
        // An older review record may carry a DJ number, which the index cannot catch.
        if (underReview) throw Object.assign(new Error("Already under review."), { underReview: true });
        // Kept for manual review; never dropped.
        return {
          orderNumber: reviewNumber,
          payment_status: "PENDING",
          paymentGatewayResponse: gatewayResponse,
        };
      },
    });

    let order;
    try {
      order = await createOrder();
    } catch (error) {
      // The customer has paid: keep a record even if the order cannot be built.
      // A parallel request may have completed it while this one failed.
      // A failed lookup must not stop the review record below.
      if (await User_Order.findOne({ razorpayPaymentId }).catch(() => null))
        return errorRes(res, 409, "This payment has already been used.");
      if (error.underReview || error.keyValue?.orderNumber === reviewNumber) {
        // The first record may have been saved before capture or during a gateway outage.
        // Only a capture is written: a slower parallel request may hold an older status.
        if (payment.status === "captured")
          await User_Order.updateMany(review, {
            "paymentGatewayResponse.amount": payment.amount,
            "paymentGatewayResponse.currency": payment.currency,
            "paymentGatewayResponse.status": payment.status,
          }).catch((err) =>
            console.error("Razorpay review record not updated:", razorpayPaymentId, err.message)
          );
        console.warn("Razorpay payment needs review:", razorpayPaymentId);
        return unverified();
      }
      // Not for a second use of the payment: that one already has its order.
      if (!error.keyPattern?.razorpayPaymentId && !underReview) {
        await User_Order.create({
          // Its own number, so a numbering collision cannot block this save too.
          orderNumber: reviewNumber,
          buyer: userId,
          payment_mode: "ONLINE",
          payment_status: "PENDING",
          cc_orderId: orderCreationId,
          // The address is kept raw: a bad pincode must not fail this save.
          paymentGatewayResponse: {
            ...gatewayResponse,
            items: cartItems,
            shippingAddress,
            error: error.message,
          },
        }).catch(() => console.error("Unrecorded Razorpay payment:", razorpayPaymentId));
      }
      throw error;
    }
    if (order.payment_status !== "COMPLETE") {
      console.warn("Razorpay payment needs review:", razorpayPaymentId);
      return unverified();
    }
    // The order is recorded: from here a failure is logged, never returned.
    await User_Order.updateMany(review, { payment_status: "FAILED" }).catch((err) =>
      console.error("Paid Razorpay order still has an open review record:", razorpayPaymentId, err.message)
    );

    // Empty cart
    try {
      const cart = await User_Cart.findOne({ userId });
      if (cart) {
        cart.products = [];
        await cart.save();
      }
    } catch (err) {
      console.error("Razorpay cart clear failed:", err.message);
    }

    // Update products' availability
    await Promise.all(
      order.items.map(async (item) => {
        try {
          const product = await Product.findById(item.product);
          if (product) {
            product.availability = product.availability - item.quantity;
            await product.save();
          }
        } catch (err) {
          console.error("Failed to update availability:", err);
        }
      })
    );

    await order.populate([
      { path: "buyer", select: "_id displayName email" },
      { path: "products.product" },
      { path: "coupon_applied" },
    ]).catch((err) => console.error("Razorpay order populate failed:", razorpayPaymentId, err.message));

    return successRes(res, {
      order,
      orderId: razorpayOrderId,
      paymentId: razorpayPaymentId,
      message: "Order placed successfully.",
    });
  } catch (error) {
    // Two verifications racing: the unique index lets one through.
    if (error.code === 11000 && error.keyPattern?.razorpayPaymentId)
      return errorRes(res, 409, "This payment has already been used.");
    // The customer may have paid: leave the id to look the payment up by.
    console.error("Razorpay verification failed:", req.body.razorpayPaymentId);
    internalServerError(res, error);
  }
};

// ccavenue controllers
module.exports.ccavenue_creatOrder_post = async (req, res) => {
  const { _id: userId } = req.user;
  const { products, coupon_applied, shippingAddress,
          discountAmount, shippingAmount, taxAmount } = req.body;

  // Strings would concatenate into grandTotal, negatives would lower it.
  const badAmount = [discountAmount, shippingAmount, taxAmount].some(
    (v) => v != null && v !== "" && !(Number.isFinite(v) && v >= 0)
  );
  if (badAmount) return errorRes(res, 400, "Invalid order amounts.");
  if (coupon_applied && !mongoose.isObjectIdOrHexString(coupon_applied))
    return errorRes(res, 400, "Invalid coupon.");

  if (!products || !shippingAddress)
    return errorRes(res, 400, "All fields are required.");
  if (products.length === 0) return errorRes(res, 400, "Cart is empty.");

  try {
    // Numbers and numeric strings only: Number() would let true and [2] through.
    const isQuantity = (q) =>
      ["number", "string"].includes(typeof q) && Number.isInteger(Number(q)) && Number(q) > 0;
    if (!products.every((item) => isQuantity(item?.quantity)))
      return errorRes(res, 400, "Invalid quantity.");

    // Map frontend products to cartItems
    const cartItems = products.map((item) => ({
      productId: item.product,
      quantity: item.quantity,
      variantId: item.variant || null
    }));

    const order = await User_Order.createWithSnapshots({
      cartItems,
      buyer: userId,
      shippingAddress,
      payment_mode: "ONLINE",
      payment_status: "PENDING",
      coupon_applied: coupon_applied || undefined,
      discountAmount,
      shippingAmount,
      taxAmount,
    }, { capDiscount: true });

    await order.populate([
      { path: "buyer", select: "_id displayName email" },
      { path: "products.product" },
      { path: "coupon_applied" },
    ]);

    return successRes(res, {
      order,
      message: "Order placed successfully.",
    });
  } catch (error) {
    internalServerError(res, error);
  }
};

// Request fields a browser may set. order_id, amount and currency are ours.
const CCAV_REQUEST_FIELDS = [
  "merchant_id", "redirect_url", "cancel_url", "language",
  ...["name", "address", "city", "state", "zip", "country", "tel", "email"].map((f) => `billing_${f}`),
  ...["name", "address", "city", "state", "zip", "country", "tel"].map((f) => `delivery_${f}`),
  ...[1, 2, 3, 4, 5].map((n) => `merchant_param${n}`),
  "promo_code", "customer_identifier", "integration_type", "tid",
];
const CONTROL_CHARS = /[\x00-\x1f\x7f-\x9f]/;

// AES key is the MD5 of the working key, IV is fixed: both are CCAvenue's scheme.
const ccavKeys = (workingKey) => [
  crypto.createHash("md5").update(workingKey).digest("base64"),
  Buffer.from([...Array(16).keys()]).toString("base64"),
];

// One rounding for the amount we send and the amount we accept back.
const toPaise = (amount) => Math.round(Number(Number(amount).toFixed(2)) * 100);

const pendingOnline = (_id) => ({
  _id,
  payment_mode: "ONLINE",
  payment_status: "PENDING",
});

module.exports.ccavenuerequesthandler = catchAsync(async (request, response) => {
  const workingKey = process.env.CCAVENUE_WORKING_KEY;
  const accessCode = process.env.CCAVENUE_ACCESS_CODE;
  if (!workingKey || !accessCode)
    return errorRes(response, 503, "Payment gateway is unavailable.");

  const body = qs.parse(typeof request.body === "string" ? request.body : "");
  const order =
    mongoose.isObjectIdOrHexString(body.order_id) &&
    (await User_Order.findOne({ _id: body.order_id, buyer: request.user._id }));
  if (!order) return errorRes(response, 404, "Order not found.");
  if (order.payment_mode !== "ONLINE" || order.payment_status !== "PENDING")
    return errorRes(response, 409, "Order is not awaiting online payment.");

  const params = new URLSearchParams();
  for (const field of CCAV_REQUEST_FIELDS) {
    // A newline echoed back would fail the callback's strict parse.
    if (typeof body[field] === "string")
      params.set(field, body[field].split(CONTROL_CHARS).join(" "));
  }
  params.set("order_id", body.order_id);
  params.set("amount", order.grandTotal.toFixed(2));
  params.set("currency", "INR");

  const encRequest = ccav.encrypt(params.toString(), ...ccavKeys(workingKey));
  const url = `https://secure.ccavenue.com/transaction/transaction.do?command=initiateTransaction&encRequest=${encRequest}&access_code=${accessCode}`;
  response.writeHead(200, { "Content-Type": "text/html" });
  response.end(url);
});

const invalidPayment = (response) =>
  errorRes(response, 400, "Invalid payment response.");

// Also catches the body parser (too large, bad encoding).
module.exports.ccavenuePayloadError = (err, request, response, next) =>
  invalidPayment(response);

// Only these are read. A "%" in an echoed name or address must not reject a real payment.
const CCAV_RESPONSE_FIELDS = new Set([
  "order_id", "order_status", "currency", "amount", "tracking_id", "bank_ref_no",
]);

// Strict parse of the decrypted response; throws on anything malformed.
const parseCcavResponse = (body, workingKey) => {
  const { encResp } = qs.parse(typeof body === "string" ? body : "");
  // Node silently drops invalid hex, so check it first.
  if (typeof encResp !== "string" || !/^(?:[0-9a-f]{32})+$/i.test(encResp))
    throw new Error("Bad encResp");

  const data = new Map();
  const text = ccav.decrypt(encResp, ...ccavKeys(workingKey));
  if (CONTROL_CHARS.test(text)) throw new Error("Bad characters");
  for (const pair of text.split("&")) {
    const at = pair.indexOf("=");
    // A valueless piece is what an unencoded "&" inside an echoed value leaves.
    if (at < 1) continue;
    const key = pair.slice(0, at);
    if (!CCAV_RESPONSE_FIELDS.has(key)) continue;
    const value = decodeURIComponent(pair.slice(at + 1));
    if (data.has(key) || CONTROL_CHARS.test(key + value)) throw new Error("Bad field");
    data.set(key, value);
  }
  if (!mongoose.isObjectIdOrHexString(data.get("order_id")) || !data.get("order_status"))
    throw new Error("Missing fields");
  return Object.fromEntries(data);
};

// Money the order cannot accept is recorded on it for manual review.
const reviewRecord = (data) => ({
  cc_orderId: data.order_id,
  cc_bankRefNo: data.bank_ref_no,
  paymentGatewayResponse: {
    status: data.order_status,
    amount: data.amount,
    currency: data.currency,
    tracking_id: data.tracking_id,
  },
});

// Returns false when the money did not complete the order.
const completePayment = async (data) => {
  const filter = pendingOnline(data.order_id);
  const order = await User_Order.findOne(filter);
  if (!order) {
    console.warn("CCAvenue Success, order not pending:", data.order_id);
    // An aborted order is FAILED; a completed one (repeat callback) is left alone.
    const aborted = await User_Order.findOneAndUpdate(
      { ...filter, payment_status: "FAILED" },
      reviewRecord(data)
    );
    return !aborted;
  }

  const paid =
    data.currency === "INR" &&
    /^\d+(\.\d{1,2})?$/.test(data.amount) &&
    toPaise(data.amount) === toPaise(order.grandTotal);
  if (!paid) {
    console.warn("CCAvenue amount mismatch, review order:", data.order_id);
    await User_Order.findOneAndUpdate(filter, reviewRecord(data));
    return false;
  }

  const updated = await User_Order.findOneAndUpdate(filter, {
    cc_orderId: data.order_id,
    cc_bankRefNo: data.bank_ref_no,
    payment_status: "COMPLETE",
  });
  if (updated) {
    // The payment is recorded; a cart failure must not fail the callback.
    await User_Cart.updateOne({ userId: updated.buyer }, { $set: { products: [] } })
      .catch((err) => console.error("CCAvenue cart clear failed:", err.message));
  }
  return true;
};

module.exports.ccavenueresponsehandler = catchAsync(async (request, response) => {
  const workingKey = process.env.CCAVENUE_WORKING_KEY;
  if (!workingKey)
    return errorRes(response, 503, "Payment gateway is unavailable.");

  // NOTE: AES-CBC carries no integrity check; only CCAvenue's status API can
  // prove this message is genuine.
  let data;
  try {
    data = parseCcavResponse(request.body, workingKey);
  } catch (err) {
    // Messages are ours or from crypto/URI decoding; no payload in them.
    console.warn("CCAvenue callback rejected:", err.message);
    return invalidPayment(response);
  }

  let location = "https://www.thetribes.in";
  if (data.order_status === "Success") {
    if (await completePayment(data)) location = "https://www.thetribes.in/#/cart";
  } else if (data.order_status === "Aborted") {
    await User_Order.findOneAndUpdate(pendingOnline(data.order_id), {
      payment_status: "FAILED",
    });
  }
  response.writeHead(301, { Location: location }).end();
});
