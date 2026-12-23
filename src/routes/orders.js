import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler, requireFields } from '../lib/http.js'
import { serializeOrder } from '../lib/currency.js'
import { cancelOrder, orderInclude, placeOrders } from '../lib/orders.js'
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
    res.json(orders.map(serializeOrder))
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
    res.json(serializeOrder(order))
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
      addressId: address.id,
      paymentMethod,
      couponCode: req.body.couponCode,
      expectedTotal: req.body.expectedTotal,
      expectedTotals: req.body.expectedTotals,
    })

    res.status(201).json({
      orders,
      storeCount: orders.length,
    })
  }),
)

router.patch(
  '/:id/cancel',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json(await cancelOrder({ id: req.params.id, userId: req.user.id }, ['ORDER_PLACED']))
  }),
)

export default router
