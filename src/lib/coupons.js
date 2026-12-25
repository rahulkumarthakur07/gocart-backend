import { prisma } from './prisma.js'
import { AppError } from './http.js'

// user is the account. Without one it is null, or { id, phone } at the order: phone is the confirmed
// number, because a guest can write any email address.
export async function resolveCoupon(code, user, client = prisma) {
  if (!code) return null

  const coupon = await client.coupon.findUnique({
    where: { code: String(code).trim().toUpperCase() },
  })
  if (!coupon) throw new AppError(400, 'Invalid coupon code')
  if (coupon.expiresAt < new Date()) throw new AppError(400, 'Coupon has expired')
  if (coupon.forMember && !user?.isPlus) {
    throw new AppError(400, 'This coupon is for Plus members')
  }
  // Nobody is known yet in the cart of a guest: the order checks this again.
  if (coupon.forNewUser && user) {
    const orderCount = await client.order.count({ where: { OR: [{ userId: user.id }, ...(user.phone ? [{ purchase: { phone: user.phone } }] : [])] } })
    if (orderCount > 0) throw new AppError(400, 'This coupon is for new users only')
  }
  return coupon
}
