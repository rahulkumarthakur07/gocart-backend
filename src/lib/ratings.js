import { AppError, requireFields } from './http.js'
import { prisma } from './prisma.js'
import { text } from './validate.js'

// A review of something the shopper bought and received. userId is who bought it.
export async function rateProduct(userId, body) {
  requireFields(body, ['orderId', 'productId', 'rating', 'review'])
  const rating = Number(body.rating)
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw new AppError(400, 'Rating must be a whole number from 1 to 5')
  }
  const review = text(String(body.review), 'Review', 2000)

  const order = await prisma.order.findFirst({ where: { id: String(body.orderId), userId }, include: { orderItems: true } })
  if (!order) throw new AppError(404, 'Order not found')
  if (order.status !== 'DELIVERED') throw new AppError(400, 'You can rate a product after delivery')
  if (!order.orderItems.some((item) => item.productId === body.productId)) throw new AppError(400, 'Product is not part of this order')

  return prisma.rating.create({
    data: { rating, review, userId, productId: body.productId, orderId: order.id },
    include: { user: { select: { id: true, name: true, email: true, image: true } } },
  })
}
