// The reviews of a store's products. See products.js for ctx.
import { AppError } from '../http.js'
import { byRating, has, yesNo } from '../lists.js'
import { prisma } from '../prisma.js'
import { text } from '../validate.js'

const reviewSelect = {
  id: true,
  rating: true,
  review: true,
  createdAt: true,
  reply: true,
  repliedAt: true,
  user: { select: { name: true, image: true } },
  product: { select: { id: true, name: true, images: true, category: true } },
}

export function reviewList({ store }) {
  const where = { product: { storeId: store.id } }
  return {
    model: 'rating',
    args: { select: reviewSelect },
    where,
    search: (q) => [{ review: has(q) }, { product: { name: has(q) } }, { user: { name: has(q) } }],
    filters: { rating: byRating, reply: yesNo({ reply: { not: null } }, { reply: null }), product: (productId) => ({ productId }) },
    dates: 'createdAt',
    sorts: { created: (dir) => ({ createdAt: dir }), rating: (dir) => ({ rating: dir }), product: (dir) => ({ product: { name: dir } }), customer: (dir) => ({ user: { name: dir } }) },
    sort: ['created', 'desc'],
    extra: async () => {
      const [all, products] = await Promise.all([
        prisma.rating.aggregate({ where, _avg: { rating: true }, _count: true }),
        prisma.product.findMany({ where: { storeId: store.id, rating: { some: {} } }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      ])
      return { average: all._avg.rating, reviews: all._count, products }
    },
  }
}

export async function replyToReview({ store }, id, value) {
  const review = await prisma.rating.findFirst({
    where: { id: String(id), product: { storeId: store.id } },
  })
  if (!review) throw new AppError(404, 'Review not found')
  const reply = value ? text(value, 'Reply', 1000) : null
  return prisma.rating.update({
    where: { id: review.id },
    data: { reply, repliedAt: reply && new Date() },
    select: reviewSelect,
  })
}
