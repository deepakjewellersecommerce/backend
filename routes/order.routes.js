const express = require("express");
const orderController = require("../controllers/order.controller");
const {
  requireUserLogin,
  requireAdminLogin,
} = require("../middlewares/requireLogin");
const validate = require("../validation/validate");
const { placeOrderValidation, codOrderValidation } = require("../validation/order");
const router = express.Router();
// CCAvenue bodies are not JSON; read them whole, whatever the content type says.
const rawBody = express.text({ type: () => true, limit: "32kb" });

router.post(
  "/user/order/place",
  requireUserLogin,
  validate(codOrderValidation),
  orderController.placeOrder_post
);


// The customer may have paid already: a refused request must still leave the payment id.
const validatePayment = (req, res, next) => {
  let passed = false;
  validate(placeOrderValidation)(req, res, () => {
    passed = true;
    next();
  });
  const id = req.body?.razorpayPaymentId;
  if (!passed && typeof id === "string") console.warn("Razorpay request refused:", id);
};

// rzp
router.post("/rzp/order", requireUserLogin, orderController.createRzpOrder_post);
router.post(
  "/rzp/payment-verification",
  requireUserLogin,
  validatePayment,
  orderController.rzpPaymentVerification
);


router.get(
  "/admin/order/all",
  requireAdminLogin,
  orderController.getAllOrders_get
);

router.get(
  "/admin/order/export",
  requireAdminLogin,
  orderController.exportOrders_get
);

router.get(
  "/admin/order/yearwise",
  requireAdminLogin,
  orderController.getYearWiseorder
);

router.get(
  "/admin/order/gst-report",
  requireAdminLogin,
  orderController.getGstReport
);
router.get(
  "/user/order/all",
  requireUserLogin,
  orderController.userPreviousOrders_get
);

router.get(
  "/user/order/:orderId",
  requireUserLogin,
  orderController.userOrderDetails_get
);

router.put(
  "/user/order/update/:orderId",
  requireUserLogin,
  orderController.userOrderUpadte_put
);

router.put(
  "/admin/order/:orderId/update",
  requireAdminLogin,
  orderController.updateOrder_post
);

router.get(
  "/admin/order/:orderId/invoice",
  requireAdminLogin,
  orderController.adminDownloadInvoice
);

router.get(
  "/admin/order/:orderId",
  requireAdminLogin,
  orderController.adminOrderDetails_get
);

// ccavenue routes
router.post(
  "/ccavenue-createOrder",
  requireUserLogin,
  orderController.ccavenue_creatOrder_post
);

router.post(
  "/ccavenuerequesthandler",
  requireUserLogin,
  rawBody,
  orderController.ccavenuerequesthandler
);

router.post(
  "/ccavenueresponsehandler",
  // requireUserLogin,
  rawBody,
  orderController.ccavenuePayloadError, // parser errors only, so before the handler
  orderController.ccavenueresponsehandler
);

module.exports = router;
