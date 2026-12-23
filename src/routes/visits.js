import { Router } from 'express'
import { startOfDay } from '../lib/analytics.js'
import { liveStoreWhere } from '../lib/catalog.js'
import { AppError, asyncHandler } from '../lib/http.js'
import { prisma } from '../lib/prisma.js'
import { optionalAuth } from '../middleware/auth.js'

const router = Router()

// { visitorId, productId } for a product page, { visitorId, storeId } for a store page.
// visitorId is a random UUID the browser made up. The same visitor counts once a day for each
// page, and people who work for the store do not count.
router.post(
  '/',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const visitorId = String(req.body.visitorId ?? '').toLowerCase()
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(visitorId)) throw new AppError(400, 'visitorId must be a UUID')

    const productId = req.body.productId ? String(req.body.productId) : null
    const product = productId && (await prisma.product.findFirst({
      where: { id: productId, published: true, store: liveStoreWhere() },
      select: { storeId: true },
    }))
    const store = productId
      ? product && { id: product.storeId }
      : await prisma.store.findFirst({ where: { id: String(req.body.storeId ?? ''), ...liveStoreWhere() }, select: { id: true } })
    if (!store) throw new AppError(404, 'Page not found')

    const worksHere = [req.user?.store?.id, req.user?.staff?.store.id].includes(store.id)
    if (!worksHere) {
      await prisma.storeVisit.createMany({
        data: { storeId: store.id, productId, visitorId, day: startOfDay() },
        skipDuplicates: true,
      })
    }
    res.status(202).json({ ok: true })
  }),
)

export default router
