const z = require("zod");
// Custom validation for MongoDB ObjectId
const ObjectIdSchema = z
  .string()
  .regex(/^[0-9a-fA-F]{24}$/, "Invalid ObjectId");

// Product item within an order
const ProductItemSchema = z.object({
  product: ObjectIdSchema,
  quantity: z.number(),
  variant: ObjectIdSchema.nullish().or(z.literal("")),
});

// Shipping address for an order
// passthrough: name, phone, city and state must survive validation.
const ShippingAddressSchema = z
  .object({
    address: z.string().optional(),
    pincode: z.union([z.number(), z.string()]).optional(),
  })
  .passthrough();

// Enums for payment mode, payment status, and order status
const PaymentModeEnum = z.enum(["COD", "ONLINE"]);
const PaymentStatusEnum = z.enum(["PENDING", "COMPLETE", "FAILED"]);
const OrderStatusEnum = z.enum([
  "PLACED",
  "SHIPPED",
  "DELIVERED",
  "CANCELLED BY ADMIN",
]);

// The complete order schema
const OrderSchema = z.object({
  products: z.array(ProductItemSchema),
  coupon_applied: ObjectIdSchema.nullish().or(z.literal("")),
  shippingAddress: ShippingAddressSchema,
  payment_mode: PaymentModeEnum,
  payment_status: PaymentStatusEnum,
  order_status: OrderStatusEnum.default("PLACED"),
  cc_orderId: z.string().optional(),
  cc_bankRefNo: z.string().optional(),
  // Zod drops unlisted keys, and req.body is replaced with the result.
  orderCreationId: z.string().optional(),
  razorpayPaymentId: z.string().optional(),
  razorpayOrderId: z.string().optional(),
  razorpaySignature: z.string().optional(),
  // Checked in the controller: rejecting here would lose a payment already made.
  discountAmount: z.any(),
  shippingAmount: z.any(),
  taxAmount: z.any(),
});

const placeOrderValidation = z.object({
  body: OrderSchema,
});

// COD: only the cart is checked, so other fields real clients send pass through.
const QuantitySchema = z
  .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
  .pipe(z.number().int().positive());

const codOrderValidation = z.object({
  body: z
    .object({
      // An empty or missing list is left to the controller's "Cart is empty."
      products: z
        .array(ProductItemSchema.extend({ quantity: QuantitySchema }).passthrough())
        .nullish(),
    })
    .passthrough(),
});

module.exports = {
  placeOrderValidation,
  codOrderValidation,
};
