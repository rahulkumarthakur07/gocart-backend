import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler, requireFields } from '../lib/http.js'
import { emailOf, placeOf } from '../lib/checkout.js'
import { cancelOrder, orderInclude, placeOrders } from '../lib/orders.js'
import { mailOrder, mailReturnRequest } from '../lib/order-mail.js'
import { lookForOrders } from '../lib/order-stream.js'
import { limitIp } from '../lib/limits.js'
import { mailPurchase } from '../lib/purchase-mail.js'
import { purchaseInclude, purchaseKey, serializePurchase } from '../lib/purchases.js'
import { forShopper, requestReturn, withdrawReturn } from '../lib/returns.js'
import { optionalAuth, requireAuth } from '../middleware/auth.js'

const router = Router()

router.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const orders = await prisma.order.findMany({
      where: { userId: req.user.id },
      include: orderInclude,
      orderBy: { createdAt: 'desc' },
    })
    res.json(orders.map(forShopper))
  }),
)

// The same orders as the shopper's tracking page shows them: whole purchases with their keys, and
// the orders from before there were purchases. Counter sales are among those too.
router.get(
  '/purchases',
  requireAuth,
  asyncHandler(async (req, res) => {
    const [purchases, earlier] = await Promise.all([
      prisma.purchase.findMany({ where: { userId: req.user.id }, include: purchaseInclude, orderBy: { createdAt: 'desc' } }),
      prisma.order.findMany({ where: { userId: req.user.id, purchaseId: null }, include: orderInclude, orderBy: { createdAt: 'desc' } }),
    ])
    res.json({
      purchases: await Promise.all(purchases.map(async (purchase) => ({ ...(await serializePurchase(purchase)), key: purchaseKey(purchase) }))),
      earlier: earlier.map(forShopper),
    })
  }),
)

router.get(
  '/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const order = await prisma.order.findFirst({
      where: { id: req.params.id, userId: req.user.id },
      include: orderInclude,
    })
    if (!order) throw new AppError(404, 'Order not found')
    res.json(forShopper(order))
  }),
)

// Needs no account: the confirmed phone number (lib/checkout.js) says who orders. The body has
// { verificationId, email, address, cart, paymentMethod, couponCode?, expectedTotals }. Somebody who is
// signed in may send the addressId of a saved address, and leave out the cart to order the one
// on their account. The answer has the key that opens the order later.
router.post(
  '/',
  limitIp('order', 60, 60),
  optionalAuth,
  asyncHandler(async (req, res) => {
    const { body } = req
    requireFields(body, ['paymentMethod'])
    const paymentMethod = String(body.paymentMethod).toUpperCase()
    // STRIPE stays in the enum for later, but nothing can charge a card yet.
    if (paymentMethod === 'STRIPE') {
      throw new AppError(400, 'Card payment is not available yet. Choose cash on delivery.')
    }
    if (paymentMethod !== 'COD') throw new AppError(400, 'paymentMethod must be COD')

    const { purchase, placed } = await placeOrders({
      signedIn: req.user ?? null,
      verificationId: body.verificationId,
      email: emailOf(req.user, body),
      phone: body.phone ?? body.address?.phone,
      place: await placeOf(req.user, body),
      cart: body.cart,
      paymentMethod,
      couponCode: body.couponCode,
      expectedTotal: body.expectedTotal,
      expectedTotals: body.expectedTotals,
      visitorId: body.visitorId,
      shareLinkIds: body.shareLinkIds,
    })

    // A checkout that was sent twice gets its order again, and no second mail.
    res.status(placed ? 201 : 200).json({ ...(await serializePurchase(purchase)), key: purchaseKey(purchase) })
    if (!placed) return
    lookForOrders()
    mailPurchase(purchase)
  }),
)

router.patch(
  '/:id/cancel',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json(await cancelOrder({ id: req.params.id, userId: req.user.id }, ['ORDER_PLACED']))
    mailOrder('cancelledByCustomer', req.params.id)
  }),
)

const findOwn = (req) => prisma.order.findFirst({ where: { id: req.params.id, userId: req.user.id }, include: orderInclude })

router.post(
  '/:id/returns',
  requireAuth,
  asyncHandler(async (req, res) => {
    await requestReturn(req.user.id, req.params.id, req.body)
    const order = await findOwn(req)
    res.status(201).json(forShopper(order))
    mailReturnRequest(order)
  }),
)

router.patch(
  '/:id/returns/:returnId/withdraw',
  requireAuth,
  asyncHandler(async (req, res) => {
    await withdrawReturn(req.user.id, req.params.id, req.params.returnId)
    res.json(forShopper(await findOwn(req)))
  }),
)

export default router
