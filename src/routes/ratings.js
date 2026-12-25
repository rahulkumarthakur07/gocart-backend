import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { asyncHandler } from '../lib/http.js'
import { rateProduct } from '../lib/ratings.js'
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
    res.status(201).json(await rateProduct(req.user.id, req.body))
  }),
)

export default router
