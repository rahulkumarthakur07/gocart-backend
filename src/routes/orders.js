import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler, requireFields } from '../lib/http.js'
import { emailOf, placeOf } from '../lib/checkout.js'
import { cancelOrder, orderInclude, placeOrders, wasPlaced } from '../lib/orders.js'
import { mailOrder, mailReturnRequest } from '../lib/order-mail.js'
import { limitIp } from '../lib/limits.js'
import { announcePurchase, startPayment } from '../lib/payments.js'
import { ONLINE_METHODS } from '../lib/providers.js'
import { purchaseInclude, purchaseKey, seenOrders, seenPurchases, serializePurchase } from '../lib/purchases.js'
import { forShopper, requestReturn, withdrawReturn } from '../lib/returns.js'
import { optionalAuth, requireAuth } from '../middleware/auth.js'

const router = Router()

router.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const orders = await prisma.order.findMany({
      where: seenOrders(req.user),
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
      prisma.purchase.findMany({ where: seenPurchases(req.user), include: purchaseInclude, orderBy: { createdAt: 'desc' } }),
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
      where: { id: req.params.id, ...seenOrders(req.user) },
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
    if (paymentMethod !== 'COD' && !ONLINE_METHODS.includes(paymentMethod)) throw new AppError(400, `paymentMethod must be ${['COD', ...ONLINE_METHODS].join(', ')}`)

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
    // Paid online, the order is not one yet: `pay` says where the browser goes. If the provider does not
    // answer, the order is kept and the shopper can try again on its page.
    const waits = purchase.orders.some((order) => order.status === 'AWAITING_PAYMENT')
    const pay = waits ? await startPayment(purchase.id, paymentMethod).catch((error) => ({ error: error.status ? error.message : 'The payment could not be started' })) : undefined
    res.status(placed ? 201 : 200).json({ ...(await serializePurchase(purchase)), key: purchaseKey(purchase), pay })
    if (placed && !waits) announcePurchase(purchase)
  }),
)

router.patch(
  '/:id/cancel',
  requireAuth,
  asyncHandler(async (req, res) => {
    const cancelled = await cancelOrder({ id: req.params.id, ...seenOrders(req.user) }, ['ORDER_PLACED', 'AWAITING_PAYMENT'])
    res.json(cancelled)
    if (wasPlaced(cancelled)) mailOrder('cancelledByCustomer', req.params.id)
  }),
)

const findOwn = (req) => prisma.order.findFirst({ where: { id: req.params.id, ...seenOrders(req.user) }, include: orderInclude })

router.post(
  '/:id/returns',
  requireAuth,
  asyncHandler(async (req, res) => {
    if (!(await findOwn(req))) throw new AppError(404, 'Order not found')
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
    if (!(await findOwn(req))) throw new AppError(404, 'Order not found')
    await withdrawReturn(req.user.id, req.params.id, req.params.returnId)
    res.json(forShopper(await findOwn(req)))
  }),
)

export default router
