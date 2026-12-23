import { prisma } from './prisma.js'
import { AppError } from './http.js'

export async function resolveCoupon(code, user, client = prisma) {
  if (!code) return null

  const coupon = await client.coupon.findUnique({
    where: { code: String(code).trim().toUpperCase() },
  })
  if (!coupon) throw new AppError(400, 'Invalid coupon code')
  if (coupon.expiresAt < new Date()) throw new AppError(400, 'Coupon has expired')
  if ((coupon.forMember || coupon.forNewUser) && !user) {
    throw new AppError(400, 'Login to use this coupon')
  }
  if (coupon.forMember && !user.isPlus) {
    throw new AppError(400, 'This coupon is for Plus members')
  }
  if (coupon.forNewUser) {
    const orderCount = await client.order.count({ where: { userId: user.id } })
    if (orderCount > 0) throw new AppError(400, 'This coupon is for new users only')
  }
  return coupon
}
