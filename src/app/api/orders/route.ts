import { NextResponse } from 'next/server';
import Razorpay from 'razorpay';
import connectDB from '@/lib/db';
import Order from '@/models/Order';
import Product from '@/models/Product';
import { auth } from '@/auth';
import { OrderCreateSchema } from '@/lib/validations';
import { isValidObjectId, sanitizeMongoOperators } from '@/lib/sanitize';

// POST order API route: validates cart server-side, recomputes total from DB prices,
// creates pending order record, and initialises Razorpay transaction.
export async function POST(req: Request) {
  try {
    // 1. Validate session credentials — unauthenticated users cannot place orders
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // 2. Parse and validate request body with Zod
    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
    }

    // Sanitize to strip MongoDB operator keys before passing to Zod
    const sanitizedBody = sanitizeMongoOperators(rawBody);
    const parsed = OrderCreateSchema.safeParse(sanitizedBody);
    if (!parsed.success) {
      const firstError = parsed.error.issues[0]?.message || 'Invalid order data';
      return NextResponse.json({ error: firstError }, { status: 400 });
    }

    const { items, shippingAddress, couponCode, paymentMethod = 'Full Online' } = parsed.data;

    await connectDB();

    // 3. ─── SERVER-SIDE PRICE RECOMPUTATION (BATCHED O(1) LOOKUP) ───────────────
    // CRITICAL: We NEVER trust the client-supplied price.
    // All product prices and stock availability are fetched in 1 single batched query
    // from MongoDB Atlas, completely eliminating N+1 network latency.

    // Validate all product IDs upfront
    for (const item of items) {
      const productId = item.productId || item.product;
      if (!productId || !isValidObjectId(productId)) {
        return NextResponse.json(
          { error: `Invalid product ID: ${productId}` },
          { status: 400 }
        );
      }
    }

    // Extract unique product IDs for single-batch query
    const productIds = Array.from(new Set(items.map((item) => String(item.productId || item.product))));

    const dbProducts = await Product.find({ _id: { $in: productIds } })
      .select('name price stock images')
      .lean();

    // Map by string ID for instantaneous O(1) order-independent lookup
    const productMap = new Map<string, any>(
      dbProducts.map((p: any) => [String(p._id), p])
    );

    // Pre-aggregate requested item quantities per product across all size selections
    // to prevent multi-size over-allocation against available inventory
    const totalRequestedPerProduct = new Map<string, number>();
    for (const item of items) {
      const pId = String(item.productId || item.product);
      totalRequestedPerProduct.set(
        pId,
        (totalRequestedPerProduct.get(pId) || 0) + (Number(item.quantity) || 1)
      );
    }

    let serverComputedTotal = 0;
    const validatedItems: Array<{
      product: string;
      name: string;
      price: number;
      quantity: number;
      size: string;
      image: string;
    }> = [];

    for (const item of items) {
      const productId = String(item.productId || item.product);
      const product = productMap.get(productId);

      if (!product) {
        return NextResponse.json(
          {
            error: `The piece "${item.name || 'selected item'}" is no longer available in the vault.`,
            deletedProductId: productId,
            deletedSize: item.size,
          },
          { status: 404 }
        );
      }

      // ── Stock check ───────────────────────────────────────────────────────────
      // NOTE: This is a pre-check only. Actual atomic stock decrement happens in
      // the payment verify route AFTER payment is confirmed. This prevents
      // users from placing orders on out-of-stock items before paying.
      const totalRequested = totalRequestedPerProduct.get(productId) || item.quantity;
      if (product.stock !== undefined && product.stock < totalRequested) {
        const msg = product.stock === 0
          ? `Vault Alert: The piece "${product.name}" was just acquired by another collector.`
          : `Insufficient stock for "${product.name}". Only ${product.stock} available.`;
        return NextResponse.json(
          {
            error: msg,
            outOfStockProductId: productId,
            outOfStockSize: item.size,
            availableStock: product.stock,
          },
          { status: 409 }
        );
      }

      // Use DB price, completely ignoring client-supplied price
      const lineTotal = product.price * item.quantity;
      serverComputedTotal += lineTotal;

      validatedItems.push({
        product: productId,
        name: product.name,
        price: product.price,  // DB price — authoritative
        quantity: item.quantity,
        size: item.size,
        image: (product.images as string[])[0] || '',
      });
    }

    // 4. ─── COUPON APPLICATION (server-side) ─────────────────────────────────
    // Coupon is applied server-side here, not trusted from the client.
    let discountAmount = 0;
    let appliedCouponCode: string | undefined;

    if (couponCode) {
      const PromoCode = (await import('@/models/PromoCode')).default;
      const promo = await PromoCode.findOne({
        code: couponCode.toUpperCase().trim(),
        isActive: true,
      }).lean() as any;

      if (promo) {
        // Check expiry
        const isExpired = promo.expiresAt && new Date(promo.expiresAt) < new Date();
        // Check global usage limit (0 = unlimited)
        const isOverGlobalLimit = promo.usageLimit > 0 && promo.usageCount >= promo.usageLimit;
        // Check per-user limit
        const userUsageCount = (promo.usedBy || []).filter(
          (uid: any) => uid.toString() === (session.user?.id ?? '')
        ).length;
        const isOverUserLimit = promo.perUserLimit && userUsageCount >= promo.perUserLimit;
        // Check minimum order amount
        const meetsMinOrder = serverComputedTotal >= (promo.minOrderAmount || 0);

        if (!isExpired && !isOverGlobalLimit && !isOverUserLimit && meetsMinOrder) {
          if (promo.discountType === 'percentage') {
            discountAmount = Math.round((serverComputedTotal * promo.discountValue) / 100);
          } else {
            discountAmount = promo.discountValue;
          }
          // Floor discount to prevent negative totals
          discountAmount = Math.min(discountAmount, serverComputedTotal);
          appliedCouponCode = promo.code;
        }
      }
    }

    const finalAmount = Math.max(1, serverComputedTotal - discountAmount); // Minimum ₹1

    // 5. Guard against zero/negative amounts (should never happen after the above, but belt+suspenders)
    if (finalAmount <= 0) {
      return NextResponse.json({ error: 'Invalid order total' }, { status: 400 });
    }

    // 6. Calculate payment breakdown based on payment method
    let razorpayChargeAmount = finalAmount; // Default full online (INR)
    let paidAmount = finalAmount;
    let codAmountDue = 0;
    let codFee = 0;

    if (paymentMethod === 'Partial COD') {
      const tokenAmount = Math.round(finalAmount * 0.20); // 20% advance token
      codFee = 59; // ₹59 flat COD handling fee
      razorpayChargeAmount = tokenAmount + codFee; // Amount to pay online NOW
      paidAmount = razorpayChargeAmount;
      codAmountDue = finalAmount - tokenAmount; // Balance due to courier on delivery
    }

    // 7. Instantiate Razorpay SDK client using environment secrets
    const razorpay = new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID || '',
      key_secret: process.env.RAZORPAY_KEY_SECRET || '',
    });

    // 8. Create order log record in MongoDB database with Pending status
    const newOrder = await Order.create({
      user: session.user.id,
      items: validatedItems,         // Server-validated items with DB prices
      totalAmount: finalAmount,      // Server-computed total — NOT from client
      shippingAddress,
      paymentStatus: 'Pending',
      paymentMethod,
      paidAmount,
      codAmountDue,
      codFee,
      appliedCoupon: appliedCouponCode,
      discountAmount,
    });

    // 9. Initialize Razorpay transaction using server-computed amount
    const razorpayOrder = await razorpay.orders.create({
      amount: razorpayChargeAmount * 100, // Razorpay expects paise (smallest currency unit)
      currency: 'INR',
      receipt: newOrder._id.toString(),
    });

    // 10. Store Razorpay order ID on our order record for later verification
    newOrder.razorpayOrderId = razorpayOrder.id;
    await newOrder.save();

    // Return only what the client needs to open the Razorpay checkout
    return NextResponse.json({
      orderId: newOrder._id,
      razorpayOrderId: razorpayOrder.id,
      amount: razorpayOrder.amount,   // Paise — Razorpay echoes back the server amount
      currency: razorpayOrder.currency,
      keyId: process.env.RAZORPAY_KEY_ID,
      serverTotal: finalAmount,
      discountApplied: discountAmount,
      paymentMethod,
      paidAmount,
      codAmountDue,
      codFee,
    });
  } catch (error: any) {
    console.error('Order creation failed:', error);
    // Never expose internal error details to the client
    return NextResponse.json({ error: 'Order creation failed. Please try again.' }, { status: 500 });
  }
}

// GET orders API route: returns lists of transaction logs (Admin protected)
// Supports ?page=1&limit=25 for high-scale memory preservation, while retaining
// backward-compatible raw array responses if query parameters are omitted.
export async function GET(req: Request) {
  try {
    // 1. Confirm administrative authorization session role privileges
    const session = await auth();
    if (!session?.user || (session.user as any).role !== 'admin') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    await connectDB();

    const { searchParams } = new URL(req.url);
    const pageParam = searchParams.get('page');

    if (pageParam) {
      const page = Math.max(1, parseInt(pageParam, 10) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '25', 10)));
      const skip = (page - 1) * limit;

      const [orders, totalOrders] = await Promise.all([
        Order.find()
          .populate('user', 'name email')
          .sort('-createdAt')
          .skip(skip)
          .limit(limit)
          .lean(),
        Order.countDocuments(),
      ]);

      const { syncPendingOrdersBatch } = await import('@/lib/razorpaySync');
      const syncedOrders = await syncPendingOrdersBatch(orders);

      return NextResponse.json({
        orders: syncedOrders,
        pagination: {
          page,
          limit,
          totalOrders,
          totalPages: Math.ceil(totalOrders / limit),
        },
      });
    }

    // Backward-compatible fallback: return full raw array if no ?page= param
    const orders = await Order.find()
      .populate('user', 'name email')
      .sort('-createdAt')
      .lean();

    const { syncPendingOrdersBatch } = await import('@/lib/razorpaySync');
    const syncedOrders = await syncPendingOrdersBatch(orders);

    return NextResponse.json(syncedOrders);
  } catch (error: any) {
    console.error('Orders fetch failed:', error);
    return NextResponse.json({ error: 'Failed to fetch orders' }, { status: 500 });
  }
}


