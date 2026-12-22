import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler, requireFields } from '../lib/http.js'
import { isLiveStore } from '../lib/catalog.js'
import { applyDiscount, resolveCoupon } from '../lib/coupons.js'
import { requireAuth } from '../middleware/auth.js'

const router = Router()

const orderInclude = {
  orderItems: { include: { product: true } },
  address: true,
  store: true,
  user: { select: { id: true, name: true, email: true, image: true } },
}

function asCart(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

router.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const orders = await prisma.order.findMany({
      where: { userId: req.user.id },
      include: orderInclude,
      orderBy: { createdAt: 'desc' },
    })
    res.json(orders)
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
    res.json(order)
  }),
)

router.post(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    requireFields(req.body, ['addressId', 'paymentMethod'])
    const paymentMethod = String(req.body.paymentMethod).toUpperCase()
    if (!['COD', 'STRIPE'].includes(paymentMethod)) {
      throw new AppError(400, 'paymentMethod must be COD or STRIPE')
    }

    const address = await prisma.address.findFirst({
      where: { id: req.body.addressId, userId: req.user.id },
    })
    if (!address) throw new AppError(400, 'Address not found')

    const cart = asCart(req.user.cart)
    const productIds = Object.keys(cart)
    if (!productIds.length) throw new AppError(400, 'Cart is empty')

    const products = await prisma.product.findMany({
      where: { id: { in: productIds } },
      include: { store: true },
    })

    const grouped = new Map()
    for (const product of products) {
      const quantity = Number(cart[product.id] || 0)
      if (!quantity) continue
      if (!product.inStock || !isLiveStore(product.store)) {
        throw new AppError(400, `${product.name} is no longer available`)
      }
      const list = grouped.get(product.storeId) || []
      list.push({ product, quantity })
      grouped.set(product.storeId, list)
    }

    if (!grouped.size) throw new AppError(400, 'Cart has no available products')

    const coupon = await resolveCoupon(req.body.couponCode, req.user)
    const couponJson = coupon
      ? {
          code: coupon.code,
          description: coupon.description,
          discount: coupon.discount,
        }
      : {}

    const orders = await prisma.$transaction(async (tx) => {
      const created = []
      for (const [storeId, items] of grouped.entries()) {
        const subtotal = items.reduce(
          (sum, item) => sum + item.product.price * item.quantity,
          0,
        )
        const total = applyDiscount(subtotal, coupon)
        const order = await tx.order.create({
          data: {
            total,
            userId: req.user.id,
            storeId,
            addressId: address.id,
            paymentMethod,
            isPaid: paymentMethod === 'STRIPE',
            isCouponUsed: Boolean(coupon),
            coupon: couponJson,
            orderItems: {
              create: items.map((item) => ({
                productId: item.product.id,
                quantity: item.quantity,
                price: item.product.price,
              })),
            },
          },
          include: orderInclude,
        })
        created.push(order)
      }

      await tx.user.update({
        where: { id: req.user.id },
        data: { cart: {} },
      })
      return created
    })

    res.status(201).json({
      orders,
      storeCount: orders.length,
    })
  }),
)

export default router
