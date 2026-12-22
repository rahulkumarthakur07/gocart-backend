import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler, requireFields } from '../lib/http.js'
import { resolveCoupon } from '../lib/coupons.js'
import { requireAuth } from '../middleware/auth.js'

const router = Router()

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const coupons = await prisma.coupon.findMany({
      where: { isPublic: true, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    })
    res.json(coupons)
  }),
)

router.post(
  '/validate',
  requireAuth,
  asyncHandler(async (req, res) => {
    requireFields(req.body, ['code'])
    const coupon = await resolveCoupon(req.body.code, req.user)
    if (!coupon) throw new AppError(400, 'Invalid coupon code')
    res.json(coupon)
  }),
)

export default router
