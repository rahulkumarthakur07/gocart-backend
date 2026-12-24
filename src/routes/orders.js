import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler, requireFields } from '../lib/http.js'
import { cancelOrder, orderInclude, placeOrders } from '../lib/orders.js'
import { mailOrder } from '../lib/order-mail.js'
import { forShopper, requestReturn, withdrawReturn } from '../lib/returns.js'
import { requireAuth } from '../middleware/auth.js'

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

router.post(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    requireFields(req.body, ['addressId', 'paymentMethod'])
    const paymentMethod = String(req.body.paymentMethod).toUpperCase()
    // STRIPE stays in the enum for later, but nothing can charge a card yet.
    if (paymentMethod === 'STRIPE') {
      throw new AppError(400, 'Card payment is not available yet. Choose cash on delivery.')
    }
    if (paymentMethod !== 'COD') throw new AppError(400, 'paymentMethod must be COD')

    const address = await prisma.address.findFirst({
      where: { id: String(req.body.addressId), userId: req.user.id },
    })
    if (!address) throw new AppError(400, 'Address not found')

    const orders = await placeOrders({
      user: req.user,
      verificationId: req.body.verificationId,
      email: req.body.email,
      addressId: address.id,
      paymentMethod,
      couponCode: req.body.couponCode,
      expectedTotal: req.body.expectedTotal,
      expectedTotals: req.body.expectedTotals,
      visitorId: req.body.visitorId,
      shareLinkIds: req.body.shareLinkIds,
    })

    res.status(201).json({
      orders,
      storeCount: orders.length,
    })
    for (const { id } of orders) mailOrder('placed', id)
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
    const [{ reason, note, items }] = order.returns
    mailOrder('returnRequested', order.id, () => [
      `Items: ${items.map((item) => `${item.quantity} × ${order.orderItems.find(({ id }) => id === item.orderItemId).product.name}`).join(', ')}`,
      `Reason: ${reason.replaceAll('_', ' ').toLowerCase()}${note ? `. ${note}` : ''}`,
    ])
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
