import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler, requireFields } from '../lib/http.js'
import { requireAuth } from '../middleware/auth.js'

const router = Router()

router.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ratings = await prisma.rating.findMany({
      where: { userId: req.user.id },
      include: { product: { select: { id: true, name: true, images: true } } },
      orderBy: { createdAt: 'desc' },
    })
    res.json(ratings)
  }),
)

router.post(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    requireFields(req.body, ['orderId', 'productId', 'rating', 'review'])
    const ratingValue = Number(req.body.rating)
    if (!Number.isInteger(ratingValue) || ratingValue < 1 || ratingValue > 5) {
      throw new AppError(400, 'Rating must be a whole number from 1 to 5')
    }

    const order = await prisma.order.findFirst({
      where: { id: req.body.orderId, userId: req.user.id },
      include: { orderItems: true },
    })
    if (!order) throw new AppError(404, 'Order not found')
    if (order.status !== 'DELIVERED') {
      throw new AppError(400, 'You can rate a product after delivery')
    }
    const purchased = order.orderItems.some(
      (item) => item.productId === req.body.productId,
    )
    if (!purchased) throw new AppError(400, 'Product is not part of this order')

    const rating = await prisma.rating.create({
      data: {
        rating: ratingValue,
        review: String(req.body.review),
        userId: req.user.id,
        productId: req.body.productId,
        orderId: order.id,
      },
      include: {
        user: { select: { id: true, name: true, email: true, image: true } },
      },
    })
    res.status(201).json(rating)
  }),
)

export default router
