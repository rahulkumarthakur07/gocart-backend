import { Router } from 'express'
import { AppError, asyncHandler } from '../lib/http.js'
import { normalizeEmail } from '../lib/emails.js'
import { invoicePdf } from '../lib/invoice.js'
import { countTry, limitIp } from '../lib/limits.js'
import { mailOrder, mailReturnRequest } from '../lib/order-mail.js'
import { cancelOrder, wasPlaced } from '../lib/orders.js'
import { prisma } from '../lib/prisma.js'
import { checkPayment, startPayment } from '../lib/payments.js'
import { mailOrderLinks } from '../lib/purchase-mail.js'
import { isKeyOf, purchaseFor, purchaseInclude, serializePurchase } from '../lib/purchases.js'
import { rateProduct } from '../lib/ratings.js'
import { requestReturn, withdrawReturn } from '../lib/returns.js'

// The orders of a shopper, without an account. A purchase is opened with its number and its key
// (lib/purchases.js), which only the shopper's browser and the emails to them have. A wrong key
// and an unknown number get the same answer.
const router = Router()
const MOST = 50

router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store')
  next()
})
router.use(limitIp('track', 600, 15))

// { orders: [{ number, key }] } gives those that open, newest first. The others are left out.
router.post(
  '/',
  asyncHandler(async (req, res) => {
    const asked = Array.isArray(req.body.orders) ? req.body.orders.slice(0, MOST) : []
    const keys = new Map(asked.filter((entry) => typeof entry?.number === 'string').map(({ number, key }) => [number, key]))
    const found = await prisma.purchase.findMany({ where: { number: { in: [...keys.keys()] } }, include: purchaseInclude, orderBy: { createdAt: 'desc' } })
    res.json({ orders: await Promise.all(found.filter((purchase) => isKeyOf(purchase, keys.get(purchase.number))).map(serializePurchase)) })
  }),
)

// { email }. For a shopper with another browser: the links go to the address the orders were
// placed with. The answer never says whether there are any.
router.post(
  '/links',
  limitIp('track-links', 10, 60),
  asyncHandler(async (req, res) => {
    const email = normalizeEmail(req.body.email)
    await countTry(['track-links', email], 3, 60)
    res.json({ ok: true })
    mailOrderLinks(email)
  }),
)

router.use(
  '/:number',
  asyncHandler(async (req, _res, next) => {
    const purchase = await purchaseFor({ number: req.params.number })
    if (!purchase || !isKeyOf(purchase, req.get('x-order-key'))) throw new AppError(404, 'Order not found')
    req.purchase = purchase
    next()
  }),
)
// An order of one store, but only one inside this purchase.
router.param('orderId', (req, _res, next, id) => {
  req.order = req.purchase.orders.find((order) => order.id === id)
  next(req.order ? undefined : new AppError(404, 'Order not found'))
})

const now = async (req) => serializePurchase(await purchaseFor({ id: req.purchase.id }))

router.get('/:number', asyncHandler(async (req, res) => res.json(await serializePurchase(req.purchase))))

router.get(
  '/:number/invoice',
  asyncHandler(async (req, res) => {
    const pdf = await invoicePdf(req.purchase)
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="invoice-${req.purchase.number}.pdf"`)
    res.send(pdf)
  }),
)

// { method }. For somebody whose payment did not work, or who wants to pay in another way. Answers
// with what the browser has to do next.
router.post(
  '/:number/pay',
  asyncHandler(async (req, res) => {
    await countTry(['pay', req.purchase.id], 15, 60)
    res.status(201).json(await startPayment(req.purchase.id, req.body.method))
  }),
)

// Asks the provider whether the money is there.
router.post(
  '/:number/payment',
  asyncHandler(async (req, res) => {
    await checkPayment(req.purchase.id)
    res.json(await now(req))
  }),
)

router.patch(
  '/:number/orders/:orderId/cancel',
  asyncHandler(async (req, res) => {
    const cancelled = await cancelOrder({ id: req.order.id }, ['ORDER_PLACED', 'AWAITING_PAYMENT'])
    res.json(await now(req))
    if (wasPlaced(cancelled)) mailOrder('cancelledByCustomer', req.order.id)
  }),
)

router.post(
  '/:number/orders/:orderId/returns',
  asyncHandler(async (req, res) => {
    await requestReturn(req.purchase.userId, req.order.id, req.body)
    const purchase = await purchaseFor({ id: req.purchase.id })
    res.status(201).json(await serializePurchase(purchase))
    mailReturnRequest(purchase.orders.find(({ id }) => id === req.order.id))
  }),
)

router.patch(
  '/:number/orders/:orderId/returns/:returnId/withdraw',
  asyncHandler(async (req, res) => {
    await withdrawReturn(req.purchase.userId, req.order.id, req.params.returnId)
    res.json(await now(req))
  }),
)

// { productId, rating, review }
router.post(
  '/:number/orders/:orderId/ratings',
  asyncHandler(async (req, res) => {
    await rateProduct(req.purchase.userId, { ...req.body, orderId: req.order.id })
    res.status(201).json(await now(req))
  }),
)

export default router
